/**
 * Dana on WhatsApp (design §6, Phase 4). Nothing here contacts Retell or Evolution: the
 * Retell client is a double that records what it was asked, the sender's fetch is a fake.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.mjs';
import { createTeam, isExcludedLead } from '../lib/team.mjs';
import { createInboxStore } from '../lib/inbox/store.mjs';
import { createSender } from '../lib/wa-send.mjs';
import { createLedger } from '../lib/property-ledger.mjs';
import { createBrochureRule } from '../lib/brochure-ask.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import {
  createDana, languageOf, leadFacts, recentContext, batchText, withLinks, clip, answerFrom,
  HUMAN_QUIET_MS, SESSION_IDLE_MS, FRESH_MS, PER_CHAT_PER_HOUR, PER_DAY, CONTEXT_MESSAGES, MAX_LINKS, MAX_ANSWER_LEN, DISCLOSURE, HANDOVER,
  BACKLOG_MS, LEGACY_DISCLOSURE, CLOSING, FIXED_LINES, requestKind, handoffDetails, brainInput, fixedLinesFrom, NEUTRAL, LEGACY_MAX_LINKS, linksIn,
  LEGACY_FRESH_MS, LEGACY_PER_CHAT_PER_HOUR, LEGACY_PER_DAY,
  PER_CHAT_PER_10MIN, PER_CHAT_PER_DAY, PER_DAY_TIERS,
} from '../lib/dana-wa.mjs';
import { createFakeBrain, brainReply, brainError } from '../lib/brain/fake.mjs';
import { REACH_CLOSING } from '../lib/reach/messages.mjs';
import { createBrain, KEY_NAME } from '../lib/brain.mjs';
import { loadConfig } from '../lib/config.mjs';
import { createPacing, TIERS } from '../lib/pacing.mjs';
import { NOT_ANSWER_LINES } from '../lib/dashboard/stats.mjs';
import * as danaCommitModule from '../lib/dana-commit.mjs';
import { confirmationText } from '../lib/viewing.mjs';
import {
  disclosure, disclosureVariants, disclosureFor, HANDOVER_VARIANTS, OUT_OF_HOURS, OUTAGE_OUT_OF_HOURS, handoverLine, outageLine, variantIndex,
} from '../lib/persona.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureHandoff } from '../lib/lead-tasks.mjs';
import { assertLinear } from './helpers/time.mjs';

/* A real brain (lib/brain.mjs) on a fake OpenAI: only for the request-body tests. */
const brainTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-dana-brain-'));
test.after(() => fs.rmSync(brainTmp, { recursive: true, force: true }));
// A POST /v1/responses answer (T25b) and the request read back as chat turns: the instructions first (only when the
// body has them, so a check on msgs[0] can still fail), then each input message (a developer message is the brain's
// system note). These tests send no tool round.
const reply200 = (content) => ({
  object: 'response', status: 'completed', error: null, incomplete_details: null,
  output: [{ id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: content, annotations: [] }] }],
  usage: { input_tokens: 10, output_tokens: 5 },
});
const chatOf = (b) => [
  ...(typeof b.instructions === 'string' ? [{ role: 'system', content: b.instructions }] : []),
  ...b.input.map((i) => ({ role: i.role === 'developer' ? 'system' : i.role, content: i.content })),
];
function realBrain(script, { team = null, env = {} } = {}) {
  const keyFile = path.join(brainTmp, `key-${Math.random().toString(36).slice(2)}.env`);
  fs.writeFileSync(keyFile, `${KEY_NAME}=sk-test-not-a-real-key-000000000000\n`, { mode: 0o600 });
  const bodies = [];
  const queue = [...script];
  const fetchImpl = async (url, init = {}) => {
    bodies.push(chatOf(JSON.parse(init.body)));
    return new Response(JSON.stringify(queue.length ? queue.shift() : reply200('ok')), { status: 200 });
  };
  const brain = createBrain({
    cfg: loadConfig({ env, ids: {}, home: path.join(brainTmp, 'no-home') }), keyFile, fetchImpl,
    runTool: async () => JSON.stringify({ count: 0, results: [] }), siteFacts: { ok: () => true, block: (l) => `SITE-FACTS-${l}`, version: () => 1 },
    now: () => Date.parse('2026-11-29T12:00:00+03:00'), sleep: async () => {}, team,
  });
  return { brain, bodies };
}

const NOW = 1_790_600_000_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const SITE = 'https://bona.azoz.uk';
const ENV = { EVOLUTION_API_URL: 'http://evo.test/', EVOLUTION_API_KEY: 'k', BONA_WA_INSTANCE: 'abdulaziz-personal' };
const LEAD = 'LEAD-20260930-0000dddd';
const CLIENT = '966511111111';
const CLIENT_JID = `${CLIENT}@s.whatsapp.net`;
const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: SITE });
const FIRST = inventory.all()[0];

const agentSays = (content) => ({ messages: [{ role: 'agent', content, message_id: 'm1' }] });
const defaultAnswer = () => agentSays('Of course. Which district do you prefer?');

/** Every number, name and message these tests use. None may reach a log line. */
const PERSONAL = [CLIENT, 'Khalid', 'Sara', 'villa in Al Khalidiyah', 'Of course. Which district', 'chat_1', 'chat_2'];
function assertClean(logs) {
  const out = JSON.stringify(logs);
  for (const needle of PERSONAL) assert.equal(out.includes(needle), false, `a log line carries "${needle}"`);
}

function harness({ answer = defaultAnswer, agentId = 'agent_wa', enabled = true, lead = {}, alerts = true, budget = null, backfill = null, evo = null, funds = null, notifyHandoff = async () => {} } = {}) {
  const s = openDb(':memory:');
  let clock = NOW;
  const team = createTeam(s, { now: () => clock });
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const staff = team.addUser({ name: 'Sara', phone: '0500000009', role: 'staff' });
  if (enabled) team.setSetting('dana_enabled', '1');
  const inbox = createInboxStore(s, { now: () => clock });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const r = evo ? evo(calls.length) : { status: 201, body: { key: { id: `KEY-${calls.length}` } } };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? {}) };
  };
  const sender = createSender({ env: ENV, team, inbox, db: s, fetchImpl, now: () => clock });
  const retell = {
    chats: [], completions: [],
    async createChat(body) { this.chats.push(body); return { chat_id: `chat_${this.chats.length}`, chat_status: 'ongoing' }; },
    async createChatCompletion(body) { this.completions.push(body); return answer(body, this); },
  };
  const notified = [];
  const logs = [];
  s.insertLead({
    lead_id: LEAD, created: NOW - DAY, updated: NOW - DAY, phone_e164: CLIENT, wa_jid: CLIENT_JID, name: 'Khalid', channel: 'whatsapp',
    match_method: 'ref', stage: 'new', stage_ts: NOW - DAY, inbox_state: 'in', inbox_since: NOW - DAY, interest: 'villa in Al Khalidiyah', ...lead,
  });
  const dana = createDana({
    db: s, inbox, team, sender, retell, inventory, notifyHandoff, siteUrl: SITE, agentId, budget, backfill, ...(funds ? { funds: funds(team, () => clock) } : {}),
    alerts: alerts ? { notify: (id, o) => { notified.push([id, o]); return Promise.resolve({ users: 1 }); } } : null,
    isExcludedLead: (l) => isExcludedLead(team, s, l), now: () => clock, log: (o) => logs.push(o), batchMs: 0,
  });
  const client = (id, ts, text, extra = {}) => inbox.upsertMessage({ key_id: id, lead_id: LEAD, jid: CLIENT_JID, direction: 'in', sender_kind: 'client', text, ts, ...extra });
  const human = (id, ts, text, kind = 'owner_number') => { inbox.upsertMessage({ key_id: id, lead_id: LEAD, jid: CLIENT_JID, direction: 'out', sender_kind: kind, text, ts, sender_user_id: kind === 'staff' ? staff.user_id : null }); inbox.noteHumanOutbound(LEAD, ts); inbox.setNeedsHuman(LEAD, 0); };
  return { s, team, staff, inbox, sender, retell, dana, calls, notified, logs, client, human, lead: () => s.getLead(LEAD), tick: (ms) => { clock += ms; }, now: () => clock };
}

/* ---------------- pure helpers ---------------- */

test('the constants are the spec\'s numbers', () => {
  assert.equal(HUMAN_QUIET_MS, 24 * HOUR);
  assert.equal(SESSION_IDLE_MS, 23 * HOUR);
  // PR-B3 (DESIGN §4.2, §6.3, §6.5): fresh for 2 h; the caps count TURNS, by warm-up tier.
  assert.equal(FRESH_MS, 2 * HOUR);
  assert.deepEqual([PER_CHAT_PER_HOUR, PER_DAY, CONTEXT_MESSAGES, MAX_LINKS, MAX_ANSWER_LEN], [20, 60, 10, 2, 1500]);
  assert.deepEqual([PER_CHAT_PER_10MIN, PER_CHAT_PER_DAY], [10, 40]);
  assert.deepEqual(PER_DAY_TIERS, [60, 120, 200], 'PER_DAY by tier (days 0-7, 8-21, 22+); PER_DAY is the strictest');
  // A legacy (Retell) chat keeps main's numbers until go-live (PLAN §2 row 7, the r1 ruling).
  assert.deepEqual([LEGACY_FRESH_MS, LEGACY_PER_CHAT_PER_HOUR, LEGACY_PER_DAY], [30 * 60_000, 6, 200]);
  // The brain migration: nameless (lib/persona.mjs).
  assert.equal(DISCLOSURE.en, "Bona's AI assistant");
  assert.equal(DISCLOSURE.ar, 'مساعدة بونا بالذكاء الاصطناعي', 'says AI explicitly, not just "smart"');
  assert.match(HANDOVER.en, /team will reply/);
  assert.match(HANDOVER.ar, /فريق بونا/);
});

test('the language is the client\'s: Arabic letters win, Latin letters else, the lead\'s language when there are no letters, Arabic as the last word', () => {
  assert.equal(languageOf({ texts: ['hello', 'كم السعر'] }), 'ar');
  assert.equal(languageOf({ texts: ['hello 4 million'] }), 'en');
  assert.equal(languageOf({ texts: ['[voice note]'], lead: { language: 'en' } }), 'en');
  assert.equal(languageOf({ texts: ['[voice note]'], lead: { language: 'fr' } }), 'ar');
  assert.equal(languageOf({ texts: [null, undefined, 42] }), 'ar');
  assert.equal(languageOf(), 'ar');
});

test('R3-BONA-API-6: a batch too short to say its language takes the chat\'s, from his earlier messages (newest first)', () => {
  const AR = 'السلام عليكم، عندكم فلل في حي الشاطئ؟';
  const EN = 'Hello, do you have villas in Al Shati?';
  const lang = (texts, earlier) => languageOf({ texts, earlier });
  // Latin and short in an Arabic chat: an acknowledgement, a name, a link, a listing id, courtesy.
  for (const t of ['Ok', 'Yes', 'ok thank you so much', 'Khalid Abdullah Alharbi', 'https://bona-real-estate.com/properties/some-villa/', 'BONA-W012', 'khalid@example.com', 'Sunday 10 am']) {
    assert.equal(lang([t], [AR]), 'ar', t);
    assert.equal(lang([t], [EN]), 'en', `${t}: an English chat stays English`);
    assert.equal(lang([t], []), 'en', `${t}: with no history, as before`);
  }
  // Earlier short answers and placeholders say nothing either; the newest message that says it decides.
  assert.equal(lang(['Yes'], ['Ok', '[voice note]', 'Khalid', AR]), 'ar');
  assert.equal(lang(['Yes'], ['Ok', AR, EN]), 'ar');
  assert.equal(lang(['Yes'], ['Ok', EN, AR]), 'en');
  assert.equal(lang(['Ok'], ['Yes', 'مرحبا']), 'ar', 'a greeting is all he wrote in letters of a language: Arabic');
  // A real switch to English switches at once, and the chat stays there.
  assert.equal(lang(['Can we continue in English? I need the price.'], [AR]), 'en');
  assert.equal(lang(['English please'], [AR]), 'en');
  assert.equal(lang(['Ok'], ['English please', AR]), 'en');
  assert.equal(lang(['ok', 'is the villa still available?'], [AR]), 'en');
  // One Arabic word never flips an English chat; an Arabic sentence does, whatever else the batch holds.
  for (const t of ['شكراً', 'تمام', 'thanks شكرا', 'السلام عليكم', 'بكم؟']) {
    assert.equal(lang([t], [EN]), 'en', t);
    assert.equal(lang([t], [AR]), 'ar', t);
    assert.equal(lang([t], []), 'ar', `${t}: with no history, as before`);
  }
  assert.equal(lang(['كم السعر؟'], [EN]), 'ar');
  assert.equal(lang(['كم', 'السعر'], [EN]), 'ar', 'a sentence sent word by word');
  assert.equal(lang(['hello', 'كم السعر'], [EN]), 'ar');
  // No letters at all: the lead's language, else Arabic (P4-9), whatever the chat.
  assert.equal(languageOf({ texts: ['[voice note]'], lead: { language: 'en' }, earlier: [AR] }), 'en');
  assert.equal(lang(['👍'], [EN]), 'ar');
  assert.equal(languageOf({ texts: ['Ok'], earlier: [null, 42, undefined] }), 'en');
});

/** The site's own prefilled WhatsApp texts, word for word: src/lib/i18n.ts (`listingWaMessage`, `formGreeting`) and the Ref line src/scripts/attribution.js adds. */
const PREFILLED = {
  en: 'Hello Bona, I’m interested in Modern Villa in Al Shati, Jeddah (BONA-W012) — https://bona-real-estate.com/properties/modern-villa-in-al-shati-jeddah/\nRef BONA-W012 · K7Q2XR',
  ar: 'مرحباً بونا، أرغب في الاستفسار عن فيلا عصرية في حي الشاطئ، جدة (BONA-W012) — https://bona-real-estate.com/ar/properties/modern-villa-in-al-shati-jeddah/\nRef BONA-W012 · K7Q2XR',
};
const PREFILLED_GREETING = { en: 'Hello Bona,\nRef BONA · K7Q2XR', ar: 'مرحباً بونا،\nRef BONA · K7Q2XR' };

test('R3-BONA-API-6: the site\'s prefilled text says a language only when nothing the client typed himself does', () => {
  const lang = (texts, earlier = []) => languageOf({ texts, earlier });
  // An English page, then one Arabic word of his own: Arabic, and it stays so. The same in one batch, or typed under the text.
  for (const site of [PREFILLED.en, PREFILLED_GREETING.en]) {
    for (const t of ['متوفر؟', 'السعر؟', 'بكم؟', 'نعم', 'السلام عليكم']) assert.equal(lang([t], [site]), 'ar', t);
    assert.equal(lang(['Ok'], ['متوفر؟', site]), 'ar');
    assert.equal(lang([site, 'متوفر؟']), 'ar');
    assert.equal(lang([`${site}\nمتوفر؟`]), 'ar');
  }
  // An Arabic page, then a short English question of his own: English. The two in ONE batch: Arabic, as on main.
  for (const site of [PREFILLED.ar, PREFILLED_GREETING.ar]) {
    assert.equal(lang(['How much?'], [site]), 'en');
    assert.equal(lang(['Ok'], ['How much?', site]), 'en');
    assert.equal(lang([site, 'How much?']), 'ar');
  }
  // Alone, or with nothing but an acknowledgement: its own language.
  for (const l of ['en', 'ar']) {
    for (const site of [PREFILLED[l], PREFILLED_GREETING[l]]) {
      assert.equal(lang([site]), l);
      assert.equal(lang(['Ok'], [site]), l);
    }
  }
  // A sentence he typed before he used the site's button still decides; a typed "ref number" is his own writing.
  assert.equal(lang([PREFILLED.en], ['السلام عليكم، عندكم فلل في حي الشاطئ؟']), 'ar');
  assert.equal(lang(['What is the ref number of this villa?'], ['السلام عليكم، عندكم فلل في حي الشاطئ؟']), 'en');
});

test('R3-BONA-API-6: one Arabic courtesy does not turn an English chat of short messages Arabic', () => {
  const lang = (texts, earlier) => languageOf({ texts, earlier });
  // "Hi", "How much?", «شكراً», then "Ok" or a time: no message is long enough to say it, his words do.
  for (const t of ['Ok', 'Sunday 10 am']) assert.equal(lang([t], ['شكراً', 'How much?', 'Hi']), 'en', t);
  // The turn of the Arabic itself is Arabic, as on main; the next "Ok" is English again.
  for (const t of ['١٠', 'شكراً']) assert.equal(lang([t], ['شكراً', 'How much?', 'Hi']), 'ar', t);
  assert.equal(lang(['شكراً'], ['How much?', 'Hi']), 'ar');
  assert.equal(lang(['Ok'], ['١٠', 'How much?', 'Hi']), 'en');
  // One Arabic word that is no courtesy decides before a Latin name does.
  assert.equal(lang(['Khalid Alharbi'], ['السعر؟']), 'ar');
  assert.equal(lang(['Ok'], ['Khalid Alharbi', 'السعر؟', 'Hi']), 'ar');
  // A greeting that comes together with a link, a listing id or a Latin name is still an Arabic client's.
  for (const t of ['https://bona-real-estate.com/properties/some-villa/', 'BONA-W012', 'Khalid Alharbi']) {
    assert.equal(lang(['السلام عليكم', t], []), 'ar', t);
    assert.equal(lang([`السلام عليكم ${t}`], []), 'ar', t);
    assert.equal(lang(['Ok'], [`السلام عليكم ${t}`]), 'ar', t);
  }
});

test('R3-BONA-API-6: a Latin name, a link or a listing id never turns a batch with Arabic in it English', () => {
  const lang = (texts, earlier = []) => languageOf({ texts, earlier });
  const LINK = 'https://bona-real-estate.com/properties/some-villa/';
  // His own question typed inside the site's message, on an Arabic and on an English page.
  const ASKED = PREFILLED.ar.replace('\nRef ', '\nهل السعر قابل للتفاوض؟\nRef ');
  const ASKED_EN_PAGE = PREFILLED.en.replace('\nRef ', '\nمتوفر؟\nRef ');
  for (const m of ['Khalid Alharbi', 'BONA-W012', LINK]) {
    // An Arabic answer to Dana after a name, an id or a link.
    for (const t of ['نعم', 'تمام', '١٠']) {
      assert.equal(lang([t], [m, PREFILLED.ar]), 'ar', `${m} / ${t}`);
      assert.equal(lang([t], [m, 'السلام عليكم']), 'ar', `${m} / ${t}`);
    }
    // In one batch with the site's Arabic text, or with his own Arabic inside the site's message; and that message alone, later.
    for (const site of [PREFILLED.ar, PREFILLED_GREETING.ar, ASKED, ASKED_EN_PAGE]) {
      assert.equal(lang([site, m]), 'ar', m);
      assert.equal(lang([site], [m]), 'ar', m);
    }
  }
  // A question in a later message, and a sentence in English, still say English; the site's English text does not.
  assert.equal(lang(['How much?'], [PREFILLED.ar]), 'en');
  assert.equal(lang([PREFILLED.ar, 'Can I visit it on Sunday?']), 'en');
  assert.equal(lang([PREFILLED.ar], ['Hello, do you have villas in Al Shati?']), 'en');
  assert.equal(lang([PREFILLED_GREETING.ar], [PREFILLED.en]), 'ar');
});

test('a long Latin name is no English sentence; an English sentence next to an Arabic courtesy is one', () => {
  const lang = (texts, earlier = []) => languageOf({ texts, earlier });
  const AR = 'عندكم فلل في حي الشاطئ؟';
  const EN = 'Hello, do you have villas in Al Shati?';
  // A name of four or more words (Dana asked for it) turned an Arabic chat English until he wrote two Arabic words in one turn.
  for (const name of ['Mohammed Saleh Al Ghamdi', 'mohammed saleh al ghamdi', 'Abdullah bin Khalid Al-Otaibi Jr.', 'Sara Ahmed Omar Bakr']) {
    assert.equal(lang([name], [AR]), 'ar', name);
    assert.equal(lang(['الأحد ١٠'], [name, AR]), 'ar', name);
    assert.equal(lang(['تمام'], [name, AR]), 'ar', name);
    assert.equal(lang(['Ok'], [name, AR]), 'ar', name);
    assert.equal(lang([name], [EN]), 'en', name);
    assert.equal(lang(['تمام'], [name, EN]), 'en', name);
    assert.equal(lang([name]), 'en', `${name}: with no history, as before`);
  }
  // A real switch to English still switches, a search without small words too.
  for (const t of ['I can come on Sunday morning', 'villa sale north jeddah corniche', 'Is Villa Al Shati Available Now', 'Budget 4 million SAR maximum cash', 'villa al shati still available', 'Good Morning Dear Sir']) assert.equal(lang([t], [AR]), 'en', t);
  // One batch: a courtesy in Arabic and an English sentence.
  for (const t of ['شكراً', 'تمام', 'السلام عليكم']) {
    assert.equal(lang([t, 'I can come on Sunday morning'], [EN]), 'en', t);
    assert.equal(lang([`${t} I can come on Sunday morning`]), 'en', t);
    assert.equal(lang([t, 'English please'], [AR]), 'en', t);
    // A name, a clock time, a link or a short question next to it says nothing.
    for (const m of ['Mohammed Saleh Al Ghamdi', 'Khalid Alharbi Sunday 10 am', 'Mohammed A. Al Ghamdi', 'Khalid Mohammed An Naimi', 'Abdullah Saleh At Tamimi', 'Contemporary Villa, Al Khalidiyah, Jeddah', 'Modern Villa Al Shati Jeddah https://bona-real-estate.com/properties/modern-villa-in-al-shati-jeddah/', 'https://example.com/english/villa', 'How much?']) assert.equal(lang([t, m], [AR]), 'ar', `${t} / ${m}`);
  }
  // Nor does a pasted listing title with of / in / the, or a link without its https; `share3` is a name, not "share".
  for (const m of ['Modern Villa in Al Shati, Jeddah', 'Plot of 980 sqm, Durrat Al Basateen', 'The River Residences, Al Salamah, Jeddah', 'Plot of 1,200 sqm behind the Corniche, Al Shati',
    'Contemporary Villa, Al Khalidiyah bona-real-estate.com/properties/the-villa-in-jeddah', 'Contemporary Villa, Al Khalidiyah www.bona-real-estate.com/the-villa', 'Modern Villa in Al Shati, Jeddah bona-real-estate.com/properties/villa-1', 'Villa english.com/villa-1', 'share3 al amir sultan']) {
    for (const t of ['شكراً', 'السلام عليكم']) {
      assert.equal(lang([t, m]), 'ar', m);
      assert.equal(lang([`${t} ${m}`]), 'ar', `${m}: in one message`);
      assert.equal(lang([`${t}، ${m}`], [EN]), 'en', `${m}: in one message, English chat`);
      assert.equal(lang([t, m], [AR]), 'ar', m);
      assert.equal(lang([t, m], [EN]), 'en', `${m}: an English chat stays English`);
    }
  }
  // A long list of words with commas is read at once (each comma could be matched in two ways: 2^n steps). 28 words
  // first: with 2^n steps they are red after seconds, 2,000 words would never end.
  const commas = (n) => lang(['شكراً', `${'Aa, '.repeat(n)}of x!`]);
  for (const full of [28, 2000]) assertLinear(`${full} words with commas`, commas, full, 1000);
  assert.equal(commas(2000), 'en');
  // A link alone, after a greeting: the greeting's language.
  for (const m of ['https://bona-real-estate.com/properties/villa-1', 'bona-real-estate.com/properties/villa-1']) {
    assert.equal(lang([m], ['السلام عليكم']), 'ar', m);
    assert.equal(lang([m], ['Hello']), 'en', m);
  }
  // A sentence stays one, with a title's words or capitals in it, and next to a link.
  for (const m of ['Interested in Trump Tower', 'INTERESTED IN THE VILLA IN AL SHATI', 'Buying in Al Shati', 'Size of the Plot', 'I Can Come In The Morning', 'Is the villa in Al Shati', 'The Villa In Al Shati Still Available', 'Viewing in the late afternoon', 'Is this one still available bona-real-estate.com/properties/villa-1']) {
    assert.equal(lang(['شكراً', m]), 'en', m);
    assert.equal(lang([`شكراً ${m}`]), 'en', `${m}: in one message`);
  }
  assert.equal(lang(['متوفر؟', 'I can come on Sunday morning'], [AR]), 'ar', 'a word of his own in Arabic: Arabic, as before');
});

test('"!", an emoji or a quote mark between an Arabic greeting and a pasted listing title, in one message: still Arabic', () => {
  const lang = (texts, earlier = []) => languageOf({ texts, earlier });
  const TITLES = ['Modern Villa in Al Shati, Jeddah', 'Plot of 980 sqm, Durrat Al Basateen', 'The River Residences, Al Salamah, Jeddah', 'Plot of 1,200 sqm behind the Corniche, Al Shati'];
  for (const m of TITLES) {
    for (const t of [`السلام عليكم! ${m}`, `شكراً!! ${m}`, `السلام عليكم 👋 ${m}`, `السلام عليكم 👋🏽${m}`, `شكراً 😊 ${m} 🙏`, `السلام عليكم. "${m}"`, `السلام عليكم - ${m}`, `السلام عليكم\n👨‍👩‍👧 ${m}`, `السلام عليكم «${m}»`]) {
      assert.equal(lang([t]), 'ar', t);
      assert.equal(lang([t], ['Hello, do you have villas in Al Shati?']), 'en', `${t}: an English chat stays English`);
    }
  }
  // A sentence of his own is one, whatever stands around it; a comma after the greeting makes no title of it.
  for (const m of ['Interested in Trump Tower', 'I can come on Sunday morning', 'Is the villa in Al Shati still available', 'The Villa In Al Shati Still Available']) {
    for (const t of [`شكراً! ${m}`, `شكراً 😊 ${m}`, `شكراً, ${m}`, `السلام عليكم 👋 ${m} 🙏`]) assert.equal(lang([t]), 'en', t);
  }
  for (const n of [2000, 20_000]) assert.equal(lang([`شكراً ${'! '.repeat(n)}Modern Villa in Al Shati, Jeddah`]), 'ar', `${n} marks`);
});

test('a message that is only a link or a listing number says no language: the site\'s text of the chat, then the stored language, then English as before', () => {
  const lang = (texts, language, earlier = []) => languageOf({ texts, earlier, lead: language === undefined ? null : { language } });
  for (const t of ['https://bona-real-estate.com/properties/some-villa/', 'bona-real-estate.com/properties/some-villa', 'BONA-W012', 'bona-005 🙏', 'BONA-W012 https://bona-real-estate.com/properties/some-villa/']) {
    assert.equal(lang([t], 'ar'), 'ar', t);
    assert.equal(lang([t], 'en'), 'en', t);
    for (const l of [null, 'fr', undefined]) assert.equal(lang([t], l), 'en', `${t}: nothing stored`);
    // What he wrote himself is stronger than what is stored.
    assert.equal(lang([t], 'ar', ['Hello, do you have villas in Al Shati?']), 'en', t);
    assert.equal(lang([t], 'en', ['السلام عليكم، عندكم فلل في حي الشاطئ؟']), 'ar', t);
    // The site's text he sent first is in the language of the page.
    assert.equal(lang([t], undefined, [PREFILLED.ar]), 'ar', t);
    assert.equal(lang([t], undefined, [PREFILLED.en]), 'en', t);
    assert.equal(lang([t, '[voice note]'], 'ar'), 'ar', `${t}, and a voice note`);
  }
  // A word he typed in Latin letters is his own: the stored language, often only the page's, does not outvote it.
  for (const t of ['Hello', 'Ok', 'How much?', 'BONA-W012 price', 'Khalid Alharbi']) assert.equal(lang([t], 'ar'), 'en', t);
  assert.equal(lang(['https://bona-real-estate.com/properties/some-villa/'], 'ar', ['Hello']), 'en');
});

test('a link next to an Arabic courtesy lends no English word to a line that has none (withoutLinks in `sentence`)', () => {
  for (const t of ['Khalid Alharbi Sunday 10 am https://example.com/the-villa-is-available', 'villa jeddah corniche obhur example.com/the/price']) {
    assert.equal(languageOf({ texts: ['شكراً', t] }), 'ar', t);
    assert.equal(languageOf({ texts: [`شكراً ${t}`] }), 'ar', `${t}: in one message`);
  }
});

test('the site\'s English text, then one Arabic courtesy, then "Ok" (R3-2, decided 25 Dec 2026): Arabic, the only thing he typed himself; one English word of his own is English', () => {
  const lang = (texts, earlier) => languageOf({ texts, earlier });
  assert.equal(lang(['Ok'], ['شكراً', PREFILLED.en]), 'ar');
  assert.equal(lang(['Is it available?'], ['شكراً', PREFILLED.en]), 'en');
  assert.equal(lang(['Ok'], ['How much?', 'شكراً', PREFILLED.en]), 'en');
});

test('lead facts: only what is set, one line each, never the phone number', () => {
  const facts = leadFacts({ name: '  Khalid\n Al  Saud ', phone_e164: CLIENT, wa_jid: CLIENT_JID, interest: 'villa', budget: null, district: '', listing_id: 'BONA-005', stage: 'new', timeline: 'x'.repeat(500) });
  assert.deepEqual(facts.split('\n'), ['Name: Khalid Al Saud', 'Interest: villa', 'Listing: BONA-005', 'Stage: new', `Timeline: ${'x'.repeat(120)}`]);
  assert.doesNotMatch(facts, /9665/);
  assert.equal(leadFacts(null), '');
  assert.equal(leadFacts({}), '');
});

test('recent context: Client / Team / Assistant (you) lines, media as placeholders, the batch left out, the newest kept inside the caps', () => {
  const m = (key_id, direction, sender_kind, text, media_type = null, ts = NOW) => ({ key_id, direction, sender_kind, text, media_type, ts });
  const rows = [
    m('a', 'in', 'client', 'hi'), m('b', 'out', 'owner_number', 'welcome'), m('c', 'out', 'staff', 'any time'),
    m('d', 'out', 'dana', 'sure'), m('e', 'in', 'client', null, '[voice note]'), m('f', 'in', 'client', 'the new one'),
  ];
  assert.equal(recentContext(rows, { exclude: new Set(['f']) }), 'Client: hi\nTeam: welcome\nTeam: any time\nAssistant (you): sure\nClient: [voice note]');
  const long = Array.from({ length: 30 }, (_, i) => m(`k${i}`, 'in', 'client', `message ${i} ${'y'.repeat(400)}`));
  const out = recentContext(long);
  assert.ok(out.length <= 3000);
  assert.ok(out.includes('message 29'), 'the newest line is kept');
  assert.ok(!out.includes('message 19'), 'at most ten lines');
  assert.ok(out.split('\n').every((l) => l.length <= 300 + 'Client: '.length));
  assert.equal(recentContext([]), '');
  assert.equal(recentContext(null), '');
});

test('the batch is the messages\' texts, one per line, media as its placeholder', () => {
  assert.equal(batchText([{ text: ' first ' }, { text: null, media_type: '[image]' }, { text: '', media_type: null }, { text: 'last' }]), 'first\n[image]\n[message]\nlast');
  assert.equal(batchText([]), '');
});

test('links: a card whose URL is not in the text is appended in the client\'s language, at most two (DESIGN §6.5), never twice', () => {
  const cards = inventory.all().slice(0, 5).map((l) => inventory.card(l));
  const en = withLinks('Two homes for you.', cards, 'en');
  assert.equal(en.links, 2);
  assert.equal(en.text.split('\n\n').length, 3);
  assert.ok(en.text.endsWith(cards[1].url.en));
  assert.ok(en.text.includes(`${cards[0].title.en} — ${cards[0].url.en}`));
  const ar = withLinks('بيتين لك.', cards, 'ar', { max: 1 });
  assert.equal(ar.links, 1);
  assert.ok(ar.text.endsWith(cards[0].url.ar));
  const already = withLinks(`See ${cards[0].url.en} and ${cards[1].url.ar}`, cards.slice(0, 2), 'en');
  assert.equal(already.links, 0, 'either language\'s URL counts as already there');
  assert.deepEqual(withLinks('', [], 'en'), { text: '', links: 0 });
});

test('clip cuts a long answer at whitespace, never mid-word when it can help it', () => {
  const words = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
  const out = clip(words, 100);
  assert.ok(out.length <= 100);
  assert.match(out, /word\d+$/);
  assert.equal(clip('short', 100), 'short');
  assert.equal(clip('x'.repeat(200), 100).length, 100, 'one endless word is simply cut');
  const emoji = clip('😀'.repeat(60), 101);
  assert.ok(emoji.length <= 101);
  assert.ok(emoji.isWellFormed(), 'a surrogate pair is never split');
  assert.equal(emoji, '😀'.repeat(50));
});

test('answerFrom: markers and markdown gone, cards become links, request_human is seen', () => {
  const completion = {
    messages: [
      { role: 'tool_call_invocation', tool_call_id: 't1', name: 'search_properties', arguments: JSON.stringify({ query: 'villa' }) },
      { role: 'tool_call_result', tool_call_id: 't1', content: JSON.stringify(JSON.stringify({ count: 1, results: [{ id: FIRST.id, slug: FIRST.slug }] })) },
      { role: 'agent', content: `**Here** is one:\n- ${FIRST.title.en}\n[[navigate:/properties/houses/]]` },
    ],
  };
  const out = answerFrom(completion, { inventory, siteUrl: SITE, language: 'en' });
  assert.equal(out.handover, false);
  assert.equal(out.links, 1);
  assert.equal(out.text, `Here is one:\n• ${FIRST.title.en}\n\n${FIRST.title.en} — ${inventory.card(FIRST).url.en}`);
  const hand = answerFrom({ messages: [{ role: 'tool_call_invocation', tool_call_id: 't2', name: 'request_human', arguments: '{"reason":"viewing"}' }, { role: 'agent', content: 'The team will reply shortly.' }] }, { inventory, siteUrl: SITE, language: 'en' });
  assert.equal(hand.handover, true);
  assert.deepEqual(answerFrom({ messages: [] }, { inventory, siteUrl: SITE, language: 'en' }), { text: '', handover: false, links: 0 });
  const unreturned = answerFrom({ messages: [
    { role: 'tool_call_invocation', tool_call_id: 't3', name: 'search_properties', arguments: JSON.stringify({ query: 'villa' }) },
    { role: 'agent', content: 'We have a few villas.' },
  ] }, { inventory, siteUrl: SITE, language: 'en' });
  assert.deepEqual(unreturned, { text: 'We have a few villas.', handover: false, links: 0 }, 'no link to a home no tool returned');
  const cardsOnly = answerFrom({ messages: completion.messages.slice(0, 2) }, { inventory, siteUrl: SITE, language: 'en' });
  assert.deepEqual(cardsOnly, { text: '', handover: false, links: 0 }, 'links never go out alone');
  assert.deepEqual(answerFrom(null, { inventory, siteUrl: SITE, language: 'en' }), { text: '', handover: false, links: 0 });
});

test('answerFrom, a brain chat: a home the reply is not about is never linked under it', () => {
  const [A, B, C] = inventory.all();
  const url = (l) => inventory.card(l).url.en;
  const searched = (id, rows) => [
    { role: 'tool_call_invocation', tool_call_id: id, name: 'search_properties', arguments: JSON.stringify({ query: 'bedrooms' }) },
    { role: 'tool_call_result', tool_call_id: id, content: JSON.stringify({ count: rows.length, results: rows.map((l) => ({ id: l.id, slug: l.slug })) }) },
  ];
  const run = (messages) => answerFrom({ messages }, { inventory, siteUrl: SITE, language: 'en', ownLinksOnly: true });
  // The live case (10 Dec 2026): "how many rooms?" about A also searched, and B was linked under A's answer.
  const own = run([...searched('t1', [B, A]), { role: 'agent', content: `It has 4 bedrooms.\n${url(A)}` }]);
  assert.equal(own.text, `It has 4 bedrooms.\n${url(A)}`, "the reply's own link stands alone");
  assert.equal(own.links, 0);
  // The Arabic page counts as a link of its own, and so does a home no search returned.
  assert.ok(!run([...searched('t2', [B]), { role: 'agent', content: `4 bedrooms.\n${inventory.card(A).url.ar}` }]).text.includes(url(B)));
  // The details of one home were read and the reply has no link: only that home may be linked.
  const details = { role: 'tool_call_invocation', tool_call_id: 't3', name: 'listing_details', arguments: JSON.stringify({ listing_id: A.id.toLowerCase() }) };
  const read = run([details, ...searched('t4', [B, C]), { role: 'agent', content: 'It has 4 bedrooms.' }]);
  assert.deepEqual([read.text, read.links], ['It has 4 bedrooms.', 0]);
  const readToo = run([details, ...searched('t5', [B, A]), { role: 'agent', content: 'It has 4 bedrooms.' }]);
  assert.equal(readToo.links, 1);
  assert.ok(readToo.text.endsWith(url(A)));
  // Two homes' details read, one recommended by name: the other one is not linked. With neither named, none is.
  const both = [details, { ...details, tool_call_id: 't3b', arguments: JSON.stringify({ listing_id: B.id }) }];
  const chosen = run([...both, ...searched('t5b', [B, A]), { role: 'agent', content: `${A.id} is the quieter one.` }]);
  assert.deepEqual([chosen.links, chosen.text.endsWith(url(A))], [1, true]);
  assert.equal(run([...both, ...searched('t5c', [B, A]), { role: 'agent', content: 'The first is quieter.' }]).links, 0);
  // Several homes came back, the reply has no link and names none of them: it may be about any, so none is linked.
  assert.deepEqual(run([...searched('t7', [B, A]), { role: 'agent', content: 'It has 2 bedrooms.' }]).links, 0);
  const named = run([...searched('t8', [B, A]), { role: 'agent', content: `${A.title.en} has 2 bedrooms.` }]);
  assert.equal(named.links, 1, 'the home it names is linked');
  assert.ok(named.text.endsWith(url(A)));
  // One home's title inside another's ("… apartment" in "… apartment — corner"): only the one the reply names.
  const pair = inventory.all().flatMap((a) => inventory.all().filter((b) => a !== b && b.title.en !== a.title.en && b.title.en.includes(a.title.en)).map((b) => [a, b]))[0];
  assert.ok(pair, 'the catalogue still has such a pair');
  const [short, long] = pair;
  const longOnly = run([...searched('t9', [short, long]), { role: 'agent', content: `${long.title.en} is available.` }]);
  assert.deepEqual([longOnly.links, longOnly.text.endsWith(url(long))], [1, true]);
  assert.equal(run([...searched('t10', [short, long]), { role: 'agent', content: `${long.title.en}, or ${short.title.en}.` }]).links, 2);
  const far = run([...searched('t11', [short, A.id === short.id ? B : A, C, long]), { role: 'agent', content: `${long.title.en} is available.` }]);
  assert.deepEqual([far.links, far.text.endsWith(url(long))], [1, true], 'the named home is seen at any rank');
  // A link that is not a home's (a map, another page) leaves the one home found as it was.
  assert.equal(run([...searched('t6', [B]), { role: 'agent', content: 'See https://maps.google.com/?q=1,2' }]).links, 1);
});

/* ---------------- createDana ---------------- */

test('createDana needs the sender and the exclusion rule; without an agent id it is not configured and does nothing', async () => {
  const h = harness();
  assert.throws(() => createDana({ db: h.s, inbox: h.inbox, team: h.team, retell: h.retell, agentId: 'a', isExcludedLead: () => false }), TypeError);
  assert.throws(() => createDana({ db: h.s, inbox: h.inbox, team: h.team, sender: h.sender, retell: h.retell, agentId: 'a' }), TypeError);
  const off = harness({ agentId: null });
  assert.equal(off.dana.configured, false);
  assert.deepEqual(off.dana.status(), { configured: false, enabled: true, pending: 0, inflight: 0 });
  off.client('C1', NOW - 1000, 'hello');
  off.dana.wake(LEAD, NOW - 1000);
  await off.dana.flush();
  assert.deepEqual(await off.dana.answer(LEAD, { ts: NOW - 1000 }), { skipped: 'not_configured' });
  assert.equal(off.calls.length, 0);
  assert.equal(off.retell.chats.length, 0);
});

test('LEGACY GUARD (main\'s outcome, PR-B3 r1): eligibility, in order, each reason on its own', () => {
  const h = harness();
  h.client('C1', NOW - 1000, 'hello');
  assert.equal(h.dana.eligible(LEAD, { ts: NOW - 1000 }).ok, true);
  assert.deepEqual(h.dana.eligible('LEAD-none'), { ok: false, reason: 'not_in_inbox' });
  h.s.updateLead(LEAD, { inbox_state: 'unsure' });
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'not_in_inbox' });
  h.s.updateLead(LEAD, { inbox_state: 'in' });
  h.team.addNever({ phone: CLIENT, note: 'x', by: 'U' });
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'not_in_inbox' }, 'a never-list number is no client');
  h.team.removeNever(CLIENT);
  h.team.setSetting('dana_enabled', '0');
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'off' });
  h.s.updateLead(LEAD, { dana_test: 1 });
  assert.equal(h.dana.eligible(LEAD).ok, true, 'the owner\'s test on this chat overrides the global switch');
  h.s.updateLead(LEAD, { dana_test: 0 });
  h.team.setSetting('dana_enabled', '1');
  h.s.updateLead(LEAD, { dana_off: 1 });
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'chat_off' });
  h.s.updateLead(LEAD, { dana_off: 0, needs_human: 1 });
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'needs_human' });
  h.s.updateLead(LEAD, { needs_human: 0, last_human_out_ts: NOW - HOUR });
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'human_recent' });
  h.tick(HUMAN_QUIET_MS - HOUR - 1);
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'human_recent' }, 'a millisecond short of 24 h');
  h.tick(1);
  assert.equal(h.dana.eligible(LEAD).ok, true, '24 h after the last human message');
  h.s.updateLead(LEAD, { wa_jid: '123456789012345@lid', phone_e164: null, wa_lid: '123456789012345@lid' });
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'lid_only' });
  h.s.updateLead(LEAD, { wa_jid: CLIENT_JID, phone_e164: CLIENT, wa_lid: null });
  assert.deepEqual(h.dana.eligible(LEAD, { ts: h.now() - LEGACY_FRESH_MS - 1 }), { ok: false, reason: 'old' });
  assert.equal(h.dana.eligible(LEAD, { ts: h.now() - LEGACY_FRESH_MS }).ok, true);
  const row = (send_id, created, lead_id = LEAD) => h.s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated) VALUES (?,?,?,?,NULL,'dana','accepted',?,?)").run(send_id, lead_id, CLIENT_JID, 't', created, created);
  for (let i = 0; i < LEGACY_PER_CHAT_PER_HOUR; i += 1) row(`D${i}`, h.now() - 10_000 - i);
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'cap_chat' });
  h.tick(HOUR);
  assert.equal(h.dana.eligible(LEAD).ok, true, 'an hour later');
  h.s.insertLead({ lead_id: 'LEAD-other', created: NOW, updated: NOW, phone_e164: '966522222222', wa_jid: '966522222222@s.whatsapp.net', channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
  for (let i = 0; i < LEGACY_PER_DAY; i += 1) row(`E${i}`, h.now() - 20_000 - i, 'LEAD-other');
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'cap_day' });
});

test('one answer: a Retell chat with the facts and context, the batch as one message, the disclosure once, the message stored as Dana\'s', async () => {
  const h = harness();
  h.human('O0', NOW - 2 * DAY, 'welcome');
  h.client('C0', NOW - 2 * DAY + 1000, 'thanks');
  h.human('O1', NOW - 2 * DAY + 2000, 'any time');
  h.client('C1', NOW - 20_000, 'hello');
  h.client('C2', NOW - 10_000, 'is the villa in Al Khalidiyah still free?');
  h.dana.wake(LEAD, NOW - 20_000);
  h.dana.wake(LEAD, NOW - 10_000);
  await h.dana.flush();

  assert.equal(h.retell.chats.length, 1, 'two wakes, one run, one chat');
  const chat = h.retell.chats[0];
  assert.equal(chat.agent_id, 'agent_wa');
  assert.deepEqual(chat.metadata, { source: 'bona-whatsapp', lead_id: LEAD });
  assert.equal(chat.retell_llm_dynamic_variables.channel, 'whatsapp');
  assert.equal(chat.retell_llm_dynamic_variables.language, 'en');
  assert.match(chat.retell_llm_dynamic_variables.lead_facts, /^Name: Khalid\nInterest: villa in Al Khalidiyah\nStage: new$/);
  assert.equal(chat.retell_llm_dynamic_variables.recent_messages, 'Team: welcome\nClient: thanks\nTeam: any time', 'the history before the batch, not the batch');
  assert.deepEqual(h.retell.completions, [{ chat_id: 'chat_1', content: 'hello\nis the villa in Al Khalidiyah still free?' }]);

  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0].body, { number: CLIENT, text: `${LEGACY_DISCLOSURE.en}\n\nOf course. Which district do you prefer?` });
  const stored = h.inbox.messagesFor(LEAD).filter((m) => m.sender_kind === 'dana');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].text, h.calls[0].body.text);
  assert.equal(stored[0].direction, 'out');
  assert.equal(stored[0].sender_user_id, null);
  const lead = h.lead();
  // Her answer counts as the first reply (2026-10-05 design R1); the human clock is untouched.
  assert.deepEqual([lead.dana_chat_id, lead.dana_chat_ts, lead.dana_introduced, lead.needs_human, lead.first_reply_ts, lead.last_human_out_ts], ['chat_1', NOW, 1, 0, NOW, NOW - 2 * DAY + 2000]);
  assert.deepEqual(h.inbox.unansweredClientMessages(LEAD), [], 'answered');
  const { latencyMs, stages, ...line } = h.logs.find((l) => l.evt === 'dana.answered');
  assert.deepEqual(line, { evt: 'dana.answered', leadId: LEAD, batch: 2, chars: h.calls[0].body.text.length, links: 0, newChat: true });
  assert.equal(latencyMs, 10_000, 'from the newest client message');
  assert.deepEqual(Object.keys(stages).sort(), ['batch', 'brain', 'guard', 'hold', 'poll']);
  assert.ok(h.logs.some((l) => l.evt === 'dana.session' && l.renewed === false));
  assert.equal(h.notified.length, 0);
  assertClean(h.logs);
});

test('the Retell chat is reused under 23 h idle and renewed after, with the conversation so far as context; no second disclosure', async () => {
  const h = harness();
  h.client('C1', NOW - 5000, 'hello');
  await h.dana.answer(LEAD, { ts: NOW - 5000 });
  h.tick(SESSION_IDLE_MS - 1000);
  h.client('C2', h.now() - 1000, 'still there?');
  const r2 = await h.dana.answer(LEAD, { ts: h.now() - 1000 });
  assert.deepEqual(r2, { answered: true, chars: 'Of course. Which district do you prefer?'.length, links: 0, newChat: false });
  assert.equal(h.retell.chats.length, 1);
  assert.equal(h.retell.completions[1].chat_id, 'chat_1');
  assert.equal(h.calls[1].body.text, 'Of course. Which district do you prefer?', 'introduced already');
  assert.equal(h.lead().dana_chat_ts, h.now());
  h.tick(SESSION_IDLE_MS + 1);
  h.client('C3', h.now() - 1000, 'and now?');
  const r3 = await h.dana.answer(LEAD, { ts: h.now() - 1000 });
  assert.equal(r3.newChat, true);
  assert.equal(h.retell.chats.length, 2);
  assert.equal(h.lead().dana_chat_id, 'chat_2');
  assert.equal(h.retell.chats[1].retell_llm_dynamic_variables.recent_messages,
    `Client: hello\nAssistant (you): ${LEGACY_DISCLOSURE.en} Of course. Which district do you prefer?\nClient: still there?\nAssistant (you): Of course. Which district do you prefer?`);
  assert.ok(h.logs.some((l) => l.evt === 'dana.session' && l.renewed === true));
  assertClean(h.logs);
});

test('an Arabic client gets the Arabic disclosure and hand-over line', async () => {
  const h = harness({ answer: (body) => agentSays('تمام. أي حي تفضل؟') });
  h.client('C1', NOW - 5000, 'السلام عليكم، عندكم فلل؟');
  await h.dana.answer(LEAD, { ts: NOW - 5000 });
  assert.equal(h.retell.chats[0].retell_llm_dynamic_variables.language, 'ar');
  assert.equal(h.calls[0].body.text, `${LEGACY_DISCLOSURE.ar}\n\nتمام. أي حي تفضل؟`);
});

test('request_human: the flag first, everyone alerted, one line, then silence until a human replies and 24 h pass', async () => {
  let asked = 0;
  const h = harness({
    answer: () => (asked++ === 0
      ? { messages: [{ role: 'tool_call_invocation', tool_call_id: 't', name: 'request_human', arguments: '{"reason":"viewing"}' }, { role: 'tool_call_result', tool_call_id: 't', content: '"{\\"ok\\":true}"' }, { role: 'agent', content: 'Sure, let me get a colleague.' }] }
      : defaultAnswer()),
  });
  h.client('C1', NOW - 5000, 'can I see it tomorrow?');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'request_human', sent: true });
  assert.equal(h.lead().needs_human, 1);
  assert.deepEqual(h.notified, [[LEAD, { reason: 'needs_human' }]]);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0].body, { number: CLIENT, text: `${LEGACY_DISCLOSURE.en}\n\n${HANDOVER.en}` }, "Dana's own words are dropped; the line is fixed, in code");
  assert.equal(h.inbox.messagesFor(LEAD).filter((m) => m.sender_kind === 'dana').length, 1);
  assert.deepEqual(h.logs.find((l) => l.evt === 'dana.handover'), { evt: 'dana.handover', leadId: LEAD, why: 'request_human', sent: true });

  h.client('C2', NOW - 1000, 'hello??');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 1000 }), { skipped: 'needs_human' });
  assert.equal(h.calls.length, 1, 'no second line, no answer');
  assert.equal(h.notified.length, 1);

  h.human('S1', NOW, 'Sara here, tomorrow at 5 works', 'staff');
  assert.equal(h.lead().needs_human, 0);
  h.tick(HOUR);
  h.client('C3', h.now() - 1000, 'great');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: h.now() - 1000 }), { skipped: 'human_recent' });
  h.tick(HUMAN_QUIET_MS);
  h.client('C4', h.now() - 1000, 'anyone?');
  assert.equal((await h.dana.answer(LEAD, { ts: h.now() - 1000 })).answered, true, 'back after 24 h of team silence');
  assertClean(h.logs);
});

test('a completion that fails on a reused chat is asked once more on a new chat; twice is a hand-over; a chat that cannot be created is one too', async () => {
  let fails = 0;
  const h = harness({
    lead: { dana_chat_id: 'chat_old', dana_chat_ts: NOW - 1000 },
    answer: (body) => { if (body.chat_id === 'chat_old') { fails += 1; const e = new Error('Retell POST -> 404'); e.status = 404; throw e; } return defaultAnswer(); },
  });
  h.client('C1', NOW - 5000, 'hello');
  assert.equal((await h.dana.answer(LEAD, { ts: NOW - 5000 })).newChat, true);
  assert.equal(fails, 1);
  assert.equal(h.retell.chats.length, 1, 'renewed once after the failure');
  assert.equal(h.lead().dana_chat_id, 'chat_1');
  assert.ok(h.logs.some((l) => l.evt === 'dana.session' && l.renewed === true));
  assert.equal(h.calls.length, 1, 'answered');
  assert.deepEqual(h.logs.filter((l) => l.evt === 'dana.retell_failed'), [{ level: 'warn', evt: 'dana.retell_failed', leadId: LEAD, status: 404 }]);

  const dead = harness({ answer: () => { throw new Error('boom'); } });
  dead.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await dead.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'retell_error', sent: true });
  assert.equal(dead.retell.chats.length, 1, 'a fresh chat is not renewed again');
  assert.equal(dead.lead().needs_human, 1);
  assert.deepEqual(dead.calls[0].body.text, `${LEGACY_DISCLOSURE.en}\n\n${HANDOVER.en}`);
  assert.ok(dead.logs.some((l) => l.evt === 'dana.retell_failed' && l.error === 'error'));

  const budget = { taken: 0, refunded: 0, take() { this.taken += 1; return true; }, refund() { this.refunded += 1; } };
  const nochat = harness({ budget });
  nochat.retell.createChat = async () => { throw new Error('down'); };
  nochat.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await nochat.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'retell_error', sent: true });
  assert.deepEqual([budget.taken, budget.refunded], [1, 1], 'the chat unit is given back');
  assertClean(h.logs.concat(dead.logs, nochat.logs));
});

test('LEGACY GUARD (main\'s outcome, PR-B3 r1): a spent budget is a hand-over before Retell is asked; the day and chat caps hand over with the line once', async () => {
  const budget = { take: () => false, refund() {} };
  const h = harness({ budget });
  h.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'budget', sent: true });
  assert.equal(h.retell.chats.length, 0);
  assert.equal(h.calls.length, 1);
  assert.equal(h.lead().needs_human, 1);

  const c = harness();
  // The clock moves two seconds per exchange: Dana's message is stored at the second it
  // went, and the next client message must be newer than it to count as unanswered.
  for (let i = 0; i < LEGACY_PER_CHAT_PER_HOUR; i += 1) {
    c.tick(2000);
    c.client(`C${i}`, c.now() - 1000, `question ${i}`);
    assert.equal((await c.dana.answer(LEAD, { ts: c.now() - 1000 })).answered, true, `answer ${i}`);
  }
  assert.equal(c.calls.length, LEGACY_PER_CHAT_PER_HOUR);
  c.tick(2000);
  c.client('C7', c.now() - 1000, 'one more');
  assert.deepEqual(await c.dana.answer(LEAD, { ts: c.now() - 1000 }), { handover: 'cap_chat', sent: true });
  assert.equal(c.calls.length, LEGACY_PER_CHAT_PER_HOUR + 1, 'the hand-over line goes once');
  assert.equal(c.lead().needs_human, 1);
  assert.deepEqual(c.notified.at(-1), [LEAD, { reason: 'needs_human' }]);
});

test('an answer with no words is a hand-over', async () => {
  const h = harness({ answer: () => ({ messages: [{ role: 'agent', content: '[[navigate:/tours/]]' }] }) });
  h.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'empty', sent: true });
  const cards = harness({ answer: () => ({ messages: [
    { role: 'tool_call_invocation', tool_call_id: 't1', name: 'search_properties', arguments: JSON.stringify({ query: 'villa' }) },
    { role: 'tool_call_result', tool_call_id: 't1', content: JSON.stringify(JSON.stringify({ count: 1, results: [{ id: FIRST.id, slug: FIRST.slug }] })) },
  ] }) });
  cards.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await cards.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'empty', sent: true }, 'cards with no words are no answer');
  assert.equal(cards.calls[0].body.text, `${LEGACY_DISCLOSURE.en}\n\n${HANDOVER.en}`, 'the line only, no links');
});

test('pre-send: the chat is re-read and a human answer that landed meanwhile drops Dana\'s; a newer client message does not', async () => {
  const refreshed = [];
  const h = harness({
    backfill: { refresh: async (lead) => { refreshed.push(lead.lead_id); h.human('O9', h.now(), 'typed on the phone meanwhile'); return { stored: 1 }; } },
  });
  h.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { skipped: 'dropped_human' });
  assert.deepEqual(refreshed, [LEAD]);
  assert.equal(h.retell.completions.length, 1, 'Retell was asked');
  assert.equal(h.calls.length, 0, 'nothing sent');
  assert.equal(h.lead().needs_human, 0);
  assert.ok(h.logs.some((l) => l.evt === 'dana.skipped' && l.reason === 'dropped_human'));

  const later = harness({ backfill: { refresh: async () => { later.client('C9', later.now(), 'and one more thing'); return { stored: 1 }; } } });
  later.client('C1', NOW - 5000, 'hello');
  assert.equal((await later.dana.answer(LEAD, { ts: NOW - 5000 })).answered, true, 'a newer client message does not drop the answer');
  assert.deepEqual(later.inbox.unansweredClientMessages(LEAD).map((m) => m.key_id), ['C9'], 'her row covers the batch she read; C9 came after it and is the next run\'s');

  const staffPending = harness({ backfill: { refresh: async () => { staffPending.inbox.insertOutbox({ send_id: 'SND-staff00000001', lead_id: LEAD, jid: CLIENT_JID, text: 'on my way', user_id: staffPending.staff.user_id, sender_kind: 'staff' }); return { stored: 0 }; } } });
  staffPending.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await staffPending.dana.answer(LEAD, { ts: NOW - 5000 }), { skipped: 'dropped_human' }, 'a team reply on its way counts');
  const broken = harness({ backfill: { refresh: async () => { throw new Error('evo down'); } } });
  broken.client('C1', NOW - 5000, 'hello');
  assert.equal((await broken.dana.answer(LEAD, { ts: NOW - 5000 })).answered, true, 'a refresh that throws is not a reason to stay silent');
});

test('a hand-over runs the pre-send check: a person who answered, or a switch turned off, meanwhile means nothing happens', async () => {
  const asks = { messages: [{ role: 'tool_call_invocation', tool_call_id: 't', name: 'request_human', arguments: '{}' }, { role: 'agent', content: 'One moment.' }] };
  let h;
  h = harness({ answer: () => { h.human('O9', h.now(), 'typed on the phone meanwhile'); return asks; } });
  h.client('C1', NOW - 5000, 'can I see it?');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { skipped: 'dropped_human' });
  assert.deepEqual([h.calls.length, h.notified.length, h.lead().needs_human], [0, 0, 0]);
  assert.ok(!h.logs.some((l) => l.evt === 'dana.handover'));

  let off;
  off = harness({ answer: () => { off.s.updateLead(LEAD, { dana_off: 1 }); throw new Error('boom'); } });
  off.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await off.dana.answer(LEAD, { ts: NOW - 5000 }), { skipped: 'chat_off' });
  assert.deepEqual([off.calls.length, off.notified.length, off.lead().needs_human], [0, 0, 0]);

  let global;
  global = harness({ answer: () => { global.team.setSetting('dana_enabled', '0'); return asks; } });
  global.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await global.dana.answer(LEAD, { ts: NOW - 5000 }), { skipped: 'off' });
  assert.deepEqual([global.calls.length, global.notified.length], [0, 0]);

  let flagged;
  flagged = harness({ answer: () => { flagged.s.updateLead(LEAD, { needs_human: 1 }); return asks; } });
  flagged.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await flagged.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'request_human', sent: false }, 'flagged meanwhile: the line went already');
  assert.equal(flagged.calls.length, 0);
  assert.deepEqual(flagged.notified, [[LEAD, { reason: 'needs_human' }]]);
  assertClean(h.logs.concat(off.logs, global.logs, flagged.logs));
});

test('a hand-over for a chat that turned lid-only meanwhile flags and alerts, and sends nothing (no phone jid to send to)', async () => {
  const asks = { messages: [{ role: 'tool_call_invocation', tool_call_id: 't', name: 'request_human', arguments: '{}' }, { role: 'agent', content: 'One moment.' }] };
  let h;
  h = harness({ answer: () => { h.s.updateLead(LEAD, { wa_jid: '123456789012345@lid', phone_e164: null }); return asks; } });
  h.client('C1', NOW - 5000, 'can I see it?');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'request_human', sent: false });
  assert.equal(h.lead().needs_human, 1);
  assert.deepEqual(h.notified, [[LEAD, { reason: 'needs_human' }]]);
  assert.equal(h.calls.length, 0, 'nothing went to Evolution');
  assert.deepEqual(h.inbox.openOutboxFor(LEAD), [], 'no outbox row either');
  assert.ok(!h.logs.some((l) => l.evt === 'dana.failed'));
  assert.deepEqual(h.logs.find((l) => l.evt === 'dana.handover'), { evt: 'dana.handover', leadId: LEAD, why: 'request_human', sent: false });
  assertClean(h.logs);
});

test('LEGACY GUARD (main\'s outcome, PR-B3 r1): a cap reached while Dana composes is a hand-over at the pre-send check, not a silent skip', async () => {
  let h;
  h = harness({ answer: () => {
    for (let i = 0; i < LEGACY_PER_CHAT_PER_HOUR; i += 1) h.s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated) VALUES (?,?,?,?,NULL,'dana','accepted',?,?)").run(`D${i}`, LEAD, CLIENT_JID, 't', h.now() - 100, h.now() - 100);
    return defaultAnswer();
  } });
  h.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'cap_chat', sent: true });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].body.text, HANDOVER.en, 'six sends of hers in this chat: she introduced herself already');
  assert.equal(h.lead().needs_human, 1);
  assertClean(h.logs);
});

test('two answers for one chat at once: the second waits for the first and never answers the same batch', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness({ answer: async () => { await gate; return defaultAnswer(); } });
  h.client('C1', NOW - 5000, 'hello');
  const a = h.dana.answer(LEAD, { ts: NOW - 5000 });
  const b = h.dana.answer(LEAD, { ts: NOW - 5000 });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.dana.status().inflight, 1);
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.answered, true);
  assert.deepEqual(rb, { skipped: 'nothing' });
  assert.equal(h.calls.length, 1, 'one send');
  assert.equal(h.retell.completions.length, 1);
  assert.equal(h.dana.status().inflight, 0);
});

test('stop() is final: a wake after it arms nothing', async () => {
  const h = harness();
  await h.dana.stop();
  h.client('C1', NOW - 5000, 'hello');
  h.dana.wake(LEAD, NOW - 5000);
  assert.equal(h.dana.status().pending, 0);
  await h.dana.flush();
  assert.equal(h.calls.length, 0);
});

test('a send that fails leaves the client flagged for the team; an uncertain one is not retried and counts as the introduction', async () => {
  const h = harness({ evo: () => ({ status: 400, body: {} }) });
  h.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'send_failed', sent: false });
  assert.equal(h.lead().needs_human, 1);
  assert.deepEqual(h.notified, [[LEAD, { reason: 'needs_human' }]]);
  assert.equal(h.inbox.messagesFor(LEAD).filter((m) => m.sender_kind === 'dana').length, 0);
  assert.equal(h.lead().dana_introduced, 0);
  assert.ok(h.logs.some((l) => l.evt === 'dana.send_failed' && l.error === 'http_400'));

  const abort = harness({ evo: () => ({ status: 500, body: {} }) });
  abort.client('C1', NOW - 5000, 'hello');
  assert.equal((await abort.dana.answer(LEAD, { ts: NOW - 5000 })).answered, true, 'it may have gone: reported as sent, never retried');
  assert.equal(abort.lead().dana_introduced, 1);
  assert.equal(abort.inbox.getOutbox(abort.inbox.openOutboxFor(LEAD)[0].send_id).status, 'uncertain');
  assert.equal(abort.calls.length, 1);
  assertClean(h.logs.concat(abort.logs));
});

test('a wake during a run runs once more when it lands; stop() drops an armed batch and waits for the run in flight', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  let n = 0;
  const h = harness({ answer: async () => { n += 1; if (n === 1) await gate; return defaultAnswer(); } });
  h.client('C1', NOW - 5000, 'hello');
  h.dana.wake(LEAD, NOW - 5000);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.dana.status().inflight, 1);
  // Stamped a second after the pinned clock: Dana's first answer is stored at NOW, and only
  // a message newer than that is unanswered.
  h.client('C2', NOW + 1000, 'and this');
  h.dana.wake(LEAD, NOW + 1000);
  assert.equal(h.dana.status().pending, 0, 'marked, not armed, while a run is in flight');
  release();
  await h.dana.flush();
  assert.equal(h.retell.completions.length, 2, 'the second message got its own run');
  assert.deepEqual(h.retell.completions.map((c) => c.content), ['hello', 'and this']);
  assert.equal(h.calls.length, 2);

  const s = harness({ answer: async () => { await new Promise((r) => setTimeout(r, 20)); return defaultAnswer(); } });
  s.client('C1', NOW - 5000, 'hello');
  s.dana.wake(LEAD, NOW - 5000);
  await new Promise((r) => setTimeout(r, 5));
  s.client('C2', NOW + 1000, 'again');
  s.dana.wake(LEAD, NOW + 1000);
  await s.dana.stop();
  assert.equal(s.calls.length, 1, 'the run in flight finished; the marked one never started');
  assert.deepEqual(s.dana.status(), { configured: true, enabled: true, pending: 0, inflight: 0 });
  const armed = harness();
  armed.client('C1', NOW - 5000, 'hello');
  armed.dana.wake(LEAD, NOW - 5000);
  assert.equal(armed.dana.status().pending, 1);
  await armed.dana.stop();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(armed.calls.length, 0, 'an armed batch is dropped');
});

test('a client message that arrives while Dana composes is not covered by her answer; her row says what it answered', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness({ answer: async () => { await gate; return defaultAnswer(); } });
  h.client('C1', NOW - 5000, 'hello');
  const run = h.dana.answer(LEAD, { ts: NOW - 5000 });
  await new Promise((r) => setTimeout(r, 5));
  h.tick(4000);
  h.client('C2', h.now() - 1000, 'and a villa in Obhur?');
  release();
  assert.equal((await run).answered, true);
  const row = h.s.db.prepare("SELECT * FROM wa_outbox WHERE lead_id = ? AND sender_kind = 'dana'").get(LEAD);
  assert.equal(row.covers_ts, NOW - 5000, 'the newest message of the batch she answered');
  assert.equal(row.status, 'accepted');
  assert.equal(row.text, h.calls[0].body.text, 'the row holds exactly what went out');
  assert.deepEqual(h.inbox.unansweredClientMessages(LEAD).map((m) => m.key_id), ['C2'], 'stamped during the round trip: still hers to answer');
  h.dana.wake(LEAD, h.now() - 1000);
  await h.dana.flush();
  assert.equal(h.retell.completions.length, 2);
  assert.equal(h.retell.completions[1].content, 'and a villa in Obhur?');
  assert.deepEqual(h.inbox.unansweredClientMessages(LEAD), []);
});

test('nothing to answer, and a run that throws, are a line each and never a rejection', async () => {
  const h = harness();
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW }), { skipped: 'nothing' });
  h.inbox.unansweredClientMessages = () => { throw new TypeError(`${CLIENT} boom`); };
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW }), { error: 'failed' });
  assert.deepEqual(h.logs.filter((l) => l.evt === 'dana.failed'), [{ level: 'error', evt: 'dana.failed', name: 'TypeError' }]);
  assertClean(h.logs);
});

/* ---------------- whole-branch review fixes (Claude + Codex) ---------------- */

const asksHuman = () => ({ messages: [{ role: 'tool_call_invocation', tool_call_id: 't', name: 'request_human', arguments: '{}' }, { role: 'agent', content: 'One moment.' }] });
const rawDanaRow = (h, sendId, status, created, leadId = LEAD) => h.s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated) VALUES (?,?,?,?,NULL,'dana',?,?,?)").run(sendId, leadId, CLIENT_JID, 't', status, created, created);

test('a cap with no client message waiting is no hand-over: no flag, no alert, no line', async () => {
  const h = harness();
  for (let i = 0; i < PER_CHAT_PER_HOUR; i += 1) rawDanaRow(h, `D${i}`, 'accepted', NOW - 10_000 - i);
  assert.equal(h.dana.eligible(LEAD).reason, 'cap_chat');
  assert.deepEqual(await h.dana.answer(LEAD), { skipped: 'nothing' });
  assert.deepEqual([h.lead().needs_human, h.notified.length, h.calls.length], [0, 0, 0]);
  assert.ok(h.logs.some((l) => l.evt === 'dana.skipped' && l.reason === 'nothing'));
  assert.ok(!h.logs.some((l) => l.evt === 'dana.handover'));
  assertClean(h.logs);
});

test('a person active within 24 h (a message older than the batch, stored meanwhile) stops a hand-over', async () => {
  let h;
  h = harness({ answer: () => {
    h.inbox.upsertMessage({ key_id: 'O8', lead_id: LEAD, jid: CLIENT_JID, direction: 'out', sender_kind: 'owner_number', text: 'typed earlier', ts: NOW - 5000 - 1000 });
    h.inbox.noteHumanOutbound(LEAD, NOW - 5000 - 1000);
    return asksHuman();
  } });
  h.client('C1', NOW - 5000, 'can I see it?');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { skipped: 'human_recent' });
  assert.deepEqual([h.lead().needs_human, h.notified.length, h.calls.length], [0, 0, 0]);
  assert.ok(!h.logs.some((l) => l.evt === 'dana.handover'));
  assertClean(h.logs);
});

test('the disclosure is decided from her sends, not only the flag: an uncertain send counts, a failed one does not', async () => {
  const h = harness();
  rawDanaRow(h, 'SND-crashed000001', 'uncertain', NOW - 60_000);
  assert.equal(h.lead().dana_introduced, 0);
  h.client('C1', NOW - 5000, 'hello');
  assert.equal((await h.dana.answer(LEAD, { ts: NOW - 5000 })).answered, true);
  assert.equal(h.calls[0].body.text, 'Of course. Which district do you prefer?', 'a send that may have gone introduced her');

  const f = harness();
  rawDanaRow(f, 'SND-failed0000001', 'failed', NOW - 60_000);
  f.client('C1', NOW - 5000, 'hello');
  assert.equal((await f.dana.answer(LEAD, { ts: NOW - 5000 })).answered, true);
  assert.equal(f.calls[0].body.text, `${LEGACY_DISCLOSURE.en}\n\nOf course. Which district do you prefer?`, 'a failed send never went');
});

test('the Sending switch off: Dana is not eligible, Retell is not asked, and a hand-over does nothing', async () => {
  const h = harness();
  h.team.setSetting('sending_enabled', '0');
  h.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(h.dana.eligible(LEAD, { ts: NOW - 5000 }), { ok: false, reason: 'sending_off' });
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { skipped: 'sending_off' });
  assert.equal(h.retell.chats.length, 0);
  assert.ok(!h.logs.some((l) => l.evt === 'dana.skipped'), 'a state, not logged');

  let g;
  g = harness({ answer: () => { g.team.setSetting('sending_enabled', '0'); return asksHuman(); } });
  g.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await g.dana.answer(LEAD, { ts: NOW - 5000 }), { skipped: 'sending_off' });
  assert.deepEqual([g.lead().needs_human, g.notified.length, g.calls.length], [0, 0, 0]);
});

/* ---------------- R1: Dana's answer counts as the first reply (2026-10-05 design) ---------------- */

test('an answer stamps first_reply_ts only while it is NULL; a later answer, or one already answered, leaves it', async () => {
  const h = harness();
  h.client('C1', NOW - 5000, 'hello');
  await h.dana.answer(LEAD, { ts: NOW - 5000 });
  assert.equal(h.lead().first_reply_ts, NOW);
  h.tick(HOUR);
  h.client('C2', h.now() - 1000, 'and the price?');
  assert.equal((await h.dana.answer(LEAD, { ts: h.now() - 1000 })).answered, true);
  assert.equal(h.lead().first_reply_ts, NOW, 'the first reply is the first');

  const earlier = harness({ lead: { first_reply_ts: NOW - DAY } });
  earlier.client('C1', NOW - 5000, 'hello');
  await earlier.dana.answer(LEAD, { ts: NOW - 5000 });
  assert.equal(earlier.lead().first_reply_ts, NOW - DAY);
});

test('an answer to a chat that left the inbox while it was on its way stamps nothing', async () => {
  let h = null;
  h = harness({ evo: (n) => { h.s.updateLead(LEAD, { inbox_state: 'unsure' }); return { status: 201, body: { key: { id: `KEY-${n}` } } }; } });
  h.client('C1', NOW - 5000, 'hello');
  assert.equal((await h.dana.answer(LEAD, { ts: NOW - 5000 })).answered, true);
  assert.equal(h.lead().first_reply_ts, null);
});

test('the hand-over line never stamps first_reply_ts: the client waits for a person, the watchdog keeps pinging', async () => {
  const h = harness({ answer: () => ({ messages: [{ role: 'tool_call_invocation', tool_call_id: 't', name: 'request_human', arguments: '{}' }] }) });
  h.client('C1', NOW - 5000, 'can I see it?');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'request_human', sent: true });
  assert.equal(h.calls.length, 1, 'the line went');
  assert.equal(h.lead().first_reply_ts, null);
});

test('an uncertain send does not stamp first_reply_ts (a missed ping is worse than an extra one)', async () => {
  const h = harness({ evo: () => ({ status: 500, body: {} }) });
  h.client('C1', NOW - 5000, 'hello');
  assert.equal((await h.dana.answer(LEAD, { ts: NOW - 5000 })).answered, true);
  assert.equal(h.lead().dana_introduced, 1);
  assert.equal(h.lead().first_reply_ts, null);
});

/* ---------------- R2: Retell out of credit (2026-10-05 design) ---------------- */

const paymentRequired = () => { const e = new Error('Retell POST -> 402'); e.name = 'RetellError'; e.status = 402; return e; };
/** A funds watch double that counts what Dana told it. */
const fundsSpy = () => {
  const seen = { out: 0, ok: 0 };
  return { seen, make: () => ({ out: () => { seen.out += 1; return Promise.resolve(null); }, ok: () => { seen.ok += 1; } }) };
};

test('a 402 on createChat is funds.out() and still a hand-over for the client', async () => {
  const f = fundsSpy();
  const h = harness({ funds: f.make });
  h.retell.createChat = async () => { throw paymentRequired(); };
  h.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'retell_error', sent: true });
  assert.deepEqual(f.seen, { out: 1, ok: 0 });
  assert.deepEqual(h.notified, [[LEAD, { reason: 'needs_human' }]], 'the team still hears of the client');
  assert.equal(h.calls[0].body.text, `${LEGACY_DISCLOSURE.en}\n\n${HANDOVER.en}`);
  assert.deepEqual(h.logs.find((l) => l.evt === 'dana.retell_failed'), { level: 'warn', evt: 'dana.retell_failed', leadId: LEAD, status: 402 });
  assertClean(h.logs);
});

test('a 402 on createChatCompletion is funds.out(); a createChat that worked clears nothing', async () => {
  const f = fundsSpy();
  const h = harness({ funds: f.make, answer: () => { throw paymentRequired(); } });
  h.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'retell_error', sent: true });
  assert.deepEqual(f.seen, { out: 1, ok: 0 }, 'only a completion that works says the credit is back');

  // A reused chat whose completion is refused: asked again on a new chat, refused again.
  const g = fundsSpy();
  const r = harness({ funds: g.make, lead: { dana_chat_id: 'chat_old', dana_chat_ts: NOW - 1000 }, answer: () => { throw paymentRequired(); } });
  r.client('C1', NOW - 5000, 'hello');
  assert.equal((await r.dana.answer(LEAD, { ts: NOW - 5000 })).handover, 'retell_error');
  assert.deepEqual(g.seen, { out: 2, ok: 0 });
});

test('a completion that works is funds.ok(); other errors never touch the funds', async () => {
  const f = fundsSpy();
  const h = harness({ funds: f.make });
  h.client('C1', NOW - 5000, 'hello');
  assert.equal((await h.dana.answer(LEAD, { ts: NOW - 5000 })).answered, true);
  assert.deepEqual(f.seen, { out: 0, ok: 1 }, 'the completion, not the createChat');

  for (const status of [400, 401, 404, 429, 500, undefined]) {
    const g = fundsSpy();
    const bad = harness({ funds: g.make });
    bad.retell.createChat = async () => { const e = new Error('nope'); e.status = status; throw e; };
    bad.client('C1', NOW - 5000, 'hello');
    assert.equal((await bad.dana.answer(LEAD, { ts: NOW - 5000 })).handover, 'retell_error');
    assert.deepEqual(g.seen, { out: 0, ok: 0 }, `status ${status}`);
  }
});

test('a funds watch that throws never costs the client the answer or the hand-over', async () => {
  const boom = () => ({ out: () => { throw new Error('watch down'); }, ok: () => { throw new Error('watch down'); } });
  const h = harness({ funds: boom });
  h.client('C1', NOW - 5000, 'hello');
  assert.equal((await h.dana.answer(LEAD, { ts: NOW - 5000 })).answered, true);
  const r = harness({ funds: boom });
  r.retell.createChat = async () => { throw paymentRequired(); };
  r.client('C1', NOW - 5000, 'hello');
  assert.deepEqual(await r.dana.answer(LEAD, { ts: NOW - 5000 }), { handover: 'retell_error', sent: true });
});

test('end to end with the real watch: two 402s push the owners once, a later success clears the flag', async () => {
  const { createFundsWatch, fundsOutSince } = await import('../lib/dana-funds.mjs');
  const pushed = [];
  let fail = true;
  const h = harness({
    funds: (team, now) => createFundsWatch({ team, now, alerts: { notifyOwners: (o) => { pushed.push(o); return Promise.resolve({ users: 1, devices: 1, ok: 1, gone: 0, failed: 0 }); } } }),
    answer: () => { if (fail) throw paymentRequired(); return defaultAnswer(); },
  });
  h.client('C1', NOW - 5000, 'hello');
  await h.dana.answer(LEAD, { ts: NOW - 5000 });
  assert.equal(fundsOutSince(h.team), NOW);
  assert.deepEqual(pushed, [{ reason: 'funds' }]);
  // The flag cleared by hand (no human message, so no 24 h quiet), an hour later: refused again.
  h.inbox.setNeedsHuman(LEAD, 0);
  h.tick(HOUR);
  h.client('C2', h.now() - 1000, 'hello again');
  assert.equal((await h.dana.answer(LEAD, { ts: h.now() - 1000 })).handover, 'retell_error');
  assert.equal(pushed.length, 1, 'no second push within 6 h');
  // The stored chat's completion is refused, the new chat made for the retry works (no ok:
  // only a completion says the credit is back), its completion is refused — out since the first refusal.
  assert.equal(fundsOutSince(h.team), NOW);
  // Topped up: the next answer clears the flag.
  fail = false;
  h.inbox.setNeedsHuman(LEAD, 0);
  h.tick(HOUR);
  h.client('C3', h.now() - 1000, 'anyone?');
  assert.equal((await h.dana.answer(LEAD, { ts: h.now() - 1000 })).answered, true);
  assert.equal(fundsOutSince(h.team), null);
  assert.equal(pushed.length, 1);
});

test('createChat working and the completion refused never clears the flag in between', async () => {
  const { createFundsWatch, fundsOutSince } = await import('../lib/dana-funds.mjs');
  const seen = [];
  const h = harness({
    funds: (team, now) => {
      const real = createFundsWatch({ team, now, alerts: { notifyOwners: () => Promise.resolve({ ok: 1 }) } });
      return { out: () => { seen.push(['out', fundsOutSince(team)]); return real.out(); }, ok: () => { seen.push(['ok', fundsOutSince(team)]); real.ok(); } };
    },
    lead: { dana_chat_id: 'chat_old', dana_chat_ts: NOW - 1000 },
    answer: () => { throw paymentRequired(); },
  });
  h.team.setSetting('retell_funds_out', String(NOW - HOUR));
  h.client('C1', NOW - 5000, 'hello');
  assert.equal((await h.dana.answer(LEAD, { ts: NOW - 5000 })).handover, 'retell_error');
  assert.equal(h.retell.chats.length, 1, 'a new chat was made for the retry, and it worked');
  assert.deepEqual(seen, [['out', NOW - HOUR], ['out', NOW - HOUR]], 'no ok() at any point');
  assert.equal(fundsOutSince(h.team), NOW - HOUR, 'out since the first refusal');
});


test('Dana explicit no-match handoff records buyer needs once and stops bot replies',async()=>{
 const h=harness({answer:()=>({messages:[{role:'tool_call_invocation',name:'request_human',arguments:JSON.stringify({reason:'serious buyer',no_match:true,budget:'3 million SAR',area:'Riyadh',property_type:'villa',timeframe:'This year'})}]})});
 h.client('NEEDS1',NOW-5000,'Please ask Abdulaziz to help find a villa');
 await h.dana.answer(LEAD,{ts:NOW-5000});
 const rows=h.s.db.prepare("SELECT * FROM lead_tasks WHERE lead_id=? AND kind='handoff'").all(LEAD);
 assert.equal(rows.length,1);assert.equal(JSON.parse(rows[0].details).no_match,true);assert.equal(JSON.parse(rows[0].details).area,'Riyadh');assert.equal(rows[0].telegram_status,'disabled');
 h.client('NEEDS2',NOW-1000,'Any update?');assert.equal((await h.dana.answer(LEAD,{ts:NOW-1000})).skipped,'needs_human');assert.equal(h.calls.length,1);
});



test('handoff commit failure never leaves a paused bot without a task; retry recovers',async()=>{
 const h=harness({answer:()=>({messages:[{role:'tool_call_invocation',name:'request_human',arguments:'{}'}]})});
 h.client('ATOMIC1',NOW-5000,'I want a person');h.s.db.exec("CREATE TRIGGER fail_task BEFORE INSERT ON lead_tasks BEGIN SELECT RAISE(ABORT,'test interruption'); END");
 assert.equal((await h.dana.answer(LEAD,{ts:NOW-5000})).error,'failed');assert.equal(h.lead().needs_human,0);assert.equal(h.calls.length,0);assert.equal(h.s.db.prepare('SELECT COUNT(*) n FROM lead_tasks').get().n,0);
 h.s.db.exec('DROP TRIGGER fail_task');await h.dana.answer(LEAD,{ts:NOW-5000});assert.equal(h.lead().needs_human,1);assert.equal(h.s.db.prepare('SELECT COUNT(*) n FROM lead_tasks').get().n,1);
});
test('a rejected Dana send creates a durable owner handoff and pauses replies',async()=>{
 const h=harness({evo:()=>({status:400,body:{}})});h.client('FAILSEND',NOW-5000,'Tell me about this home');
 const result=await h.dana.answer(LEAD,{ts:NOW-5000});assert.equal(result.handover,'send_failed');assert.equal(h.lead().needs_human,1);assert.equal(h.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id=?").get(LEAD).reason,'send_failed');
});

test('Dana handoff and rejected-send paths notify only after durable needs-human and task writes',async()=>{
 for(const reject of [false,true]){
  let h;const seen=[];h=harness({answer:reject?defaultAnswer:()=>({messages:[{role:'tool_call_invocation',name:'request_human',arguments:JSON.stringify({no_match:true,budget:'6 million'})},{role:'agent',content:'The team will reply shortly.'}]}),evo:reject?()=>({status:400}):null,notifyHandoff:async id=>{
   assert.equal(h.s.getLead(id).needs_human,1);const task=h.s.db.prepare("SELECT * FROM lead_tasks WHERE lead_id=? AND kind='handoff'").get(id);assert.ok(task);seen.push(task);
  }});
  try{h.client('C-tg',NOW-5000,'I would like a villa');await h.dana.answer(LEAD,{ts:NOW-5000});assert.equal(seen.length,1);if(!reject)assert.equal(JSON.parse(seen[0].details).no_match,true);}finally{await h.dana.stop();h.s.close();}
 }
});

/* ======================================================================================
 * PR-B3 (PLAN T12): gates, holds, pacing, never-first, caps, the stop words, request_human's kind,
 * the wording and the brain branch. A fake brain (lib/brain/fake.mjs), a fake owner test, fake
 * notes that record every call in order, and an immediate pacing unless a test hands in its own.
 * ====================================================================================== */

const T_IN = Date.parse('2026-11-29T12:00:00+03:00'); // a Sunday, inside office hours
const T_OUT = Date.parse('2026-11-27T21:00:00+03:00'); // a Friday evening
const NAMED = { name: { en: 'Dana', ar: 'دانة' } };

/** Fake owner notes: every call in order, never a send. */
function fakeNotes() {
  const calls = [];
  return {
    calls,
    handover: (lead, o) => { calls.push(['handover', lead?.lead_id ?? lead, o]); return { queued: true }; },
    stopped: (lead, reason) => { calls.push(['stopped', lead?.lead_id ?? lead, reason]); return { queued: true }; },
    alert: (code, meta) => { calls.push(['alert', code, meta]); return { queued: true }; },
    of: (kind) => calls.filter((c) => c[0] === kind),
  };
}
const immediate = { batchMs: () => 0, batchDelay: () => 0, typingFloorMs: () => 0, fifo: (fn) => fn(), tier: () => ({ ...TIERS[0] }) };

/**
 * A chat for the brain branch. `auto` makes LEAD an auto-mode lead (the owner's test chat, or own_inbox);
 * `brainOn` sets dana_brain '1'. Every client message is stored through `client()` at the fake clock.
 */
function bh({
  turns = [], auto = true, brainOn = false, configured = true, health = null, lead = {}, evo = null, pacing = immediate, commit,
  link = null, wa = null, retellAnswer = defaultAnswer, retell: withRetell = true, agentId = 'agent_wa', enabled = true, at = T_IN,
  brain: givenBrain = null, env = ENV, notes: givenNotes = null, backfill = null, notifyHandoff = async () => {}, ledger = null, brochureBatch = null,
} = {}) {
  const s = openDb(':memory:');
  let clock = at;
  const team = createTeam(s, { now: () => clock });
  team.ensureOwner({ phone: '966500000009', name: 'Owner' });
  if (enabled) team.setSetting('dana_enabled', '1');
  if (brainOn) team.setSetting('dana_brain', '1');
  const inbox = createInboxStore(s, { now: () => clock });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const r = evo ? evo(calls.length, JSON.parse(init.body)) : { status: 201, body: { key: { id: `KEY-${calls.length}` } } };
    if (r.throws) throw r.throws;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? {}) };
  };
  const sender = createSender({ env, team, inbox, db: s, fetchImpl, now: () => clock });
  const retell = withRetell ? {
    chats: [], completions: [],
    async createChat(body) { this.chats.push(body); return { chat_id: `chat_${this.chats.length}` }; },
    async createChatCompletion(body) { this.completions.push(body); return retellAnswer(body, this); },
  } : null;
  const brain = givenBrain ?? createFakeBrain({ turns, configured, health });
  const notes = givenNotes ?? fakeNotes();
  const pushed = [];
  const owners = [];
  const logs = [];
  const autoLeads = new Set(auto ? [LEAD] : []);
  const ownerTest = { autoMode: (l) => autoLeads.has(l?.lead_id), active: () => true, ownNumberOk: () => true, setAuto: (id, on) => (on ? autoLeads.add(id) : autoLeads.delete(id)) };
  s.insertLead({
    lead_id: LEAD, created: at - DAY, updated: at - DAY, phone_e164: CLIENT, wa_jid: CLIENT_JID, name: 'Khalid', channel: 'whatsapp',
    match_method: 'ref', stage: 'new', stage_ts: at - DAY, inbox_state: 'in', inbox_since: at - DAY, interest: 'villa in Al Khalidiyah', ...lead,
  });
  const slept = [];
  const laters = []; // side effects she schedules (the read receipt, "composing"): run by a test that wants them
  const build = (b = brain, n = notes) => createDana({
    db: s, inbox, team, sender, retell, inventory, siteUrl: SITE, agentId, brain: b, ownerTest, notes: n, pacing, link, wa, backfill, notifyHandoff,
    ...(commit ? { commit } : {}),
    ...(ledger ? { propertyLedger: ledger } : {}),
    ...(brochureBatch ? { brochureBatch } : {}),
    alerts: { notify: (id, o) => { pushed.push([id, o]); return Promise.resolve({}); }, notifyOwners: (o) => { owners.push(o); return Promise.resolve({}); } },
    isExcludedLead: (l) => isExcludedLead(team, s, l), now: () => clock, log: (o) => logs.push(o), batchMs: 0,
    sleep: async (ms) => { slept.push(ms); clock += ms; },
    later: (ms, fn) => { laters.push({ ms, fn }); },
  });
  const dana = build();
  /** A restart: a new createDana on the same database, with a brain and notes of its own. */
  const restart = (turns2 = [], o = {}) => {
    const b = createFakeBrain({ turns: turns2, configured: true, ...o });
    const n = fakeNotes();
    return { dana: build(b, n), brain: b, notes: n };
  };
  let k = 0;
  const client = (text, { ts = clock, id = LEAD, media = null } = {}) => {
    k += 1;
    inbox.upsertMessage({ key_id: `C${k}`, lead_id: id, jid: id === LEAD ? CLIENT_JID : `9665000000${String(k).padStart(2, '0')}@s.whatsapp.net`, direction: 'in', sender_kind: 'client', text, media_type: media, ts });
    return ts;
  };
  const staff = (text, ts = clock) => { k += 1; inbox.upsertMessage({ key_id: `S${k}`, lead_id: LEAD, jid: CLIENT_JID, direction: 'out', sender_kind: 'staff', text, ts }); };
  const danaRow = ({ covers, created = clock, text = 'ok', status = 'accepted', guarded = 0, id = LEAD, error = null, media = null }) => {
    k += 1;
    s.db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, error, covers_ts, guarded, media_kind)
                  VALUES (?,?,?,?,NULL,'dana',?,NULL,?,?,?,?,?,?)`).run(`SND-R-${String(k).padStart(8, '0')}`, id, CLIENT_JID, text, status, created, created, error, covers, guarded, media);
  };
  const sent = () => calls.filter((c) => /\/message\//.test(c.url)).map((c) => c.body.text ?? c.body.caption);
  return {
    s, team, inbox, sender, retell, brain, notes, dana, calls, pushed, owners, logs, ownerTest, client, staff, danaRow, sent, slept, restart, laters,
    lead: () => s.getLead(LEAD), tick: (ms) => { clock += ms; }, now: () => clock, set: (t) => { clock = t; },
  };
}
const ask = async (h, text, o = {}) => { const ts = h.client(text, o); return h.dana.answer(o.id ?? LEAD, { ts }); };

/* ---------- 1. gates ---------- */

test('T12 gates: identity (only once the link is wired), rule_off for own_number and owner_test, needs_human in legacy mode only, holds', async () => {
  // A mismatch a probe established (PR-INT r1: an identity merely unproven raises no alert; see inbox-wiring T14 identity).
  const idBad = bh({ wa: { ownNumberFrom: 'instance' }, link: { identityOk: () => false, identityMismatch: () => true, linkStable: () => true } });
  idBad.client('hello');
  assert.deepEqual(idBad.dana.eligible(LEAD), { ok: false, reason: 'identity' });
  assert.deepEqual(await idBad.dana.answer(LEAD, { ts: idBad.now() }), { skipped: 'identity' });
  await idBad.dana.answer(LEAD, { ts: idBad.now() });
  assert.deepEqual(idBad.owners, [{ reason: 'identity_mismatch' }], 'one owner alert, not one per message');
  assert.equal(idBad.brain.calls.length, 0);
  assert.equal(bh({ wa: { ownNumberFrom: 'owner' }, link: { identityOk: () => false } }).dana.eligible(LEAD).ok, true, 'shared mode: no identity gate');
  assert.equal(bh({ wa: { ownNumberFrom: 'instance' } }).dana.eligible(LEAD).ok, true, 'no link handed in (before PR-INT): no gate');

  const own = bh({ lead: { inbox_via: 'own_number' } });
  own.ownerTest.ownNumberOk = () => false;
  assert.deepEqual(own.dana.eligible(LEAD), { ok: false, reason: 'rule_off' });
  own.ownerTest.ownNumberOk = () => true;
  assert.equal(own.dana.eligible(LEAD).ok, true);
  const tst = bh({ lead: { inbox_via: 'owner_test' } });
  tst.ownerTest.active = () => false;
  assert.deepEqual(tst.dana.eligible(LEAD), { ok: false, reason: 'rule_off' });

  const legacy = bh({ auto: false, lead: { needs_human: 1 } });
  assert.deepEqual(legacy.dana.eligible(LEAD), { ok: false, reason: 'needs_human' }, 'legacy: an open hand-over still silences her');
  const autoH = bh({ auto: true, lead: { needs_human: 1 } });
  assert.equal(autoH.dana.eligible(LEAD).ok, true, 'auto mode: needs_human is the dashboard flag, not a gate');

  const held = bh({ lead: { dana_hold_reason: 'cap_chat', dana_hold_until: T_IN + 60_000 } });
  assert.deepEqual(held.dana.eligible(LEAD), { ok: false, reason: 'hold' });
  held.tick(60_000);
  assert.equal(held.dana.eligible(LEAD).ok, true, 'a timed hold ends at its time');
  const untilHuman = bh({ lead: { dana_hold_reason: 'loop', dana_hold_until: null } });
  untilHuman.tick(30 * DAY);
  assert.deepEqual(untilHuman.dana.eligible(LEAD), { ok: false, reason: 'hold' }, 'a hold with no time waits for a person');
});

/* ---------- 2. freshness and backlog ---------- */

test('T12 freshness: FRESH 2 h; 30 min to 2 h is backlog, answered only on a stable link and under 10 backlog answers an hour', async () => {
  assert.equal(FRESH_MS, 2 * HOUR);
  assert.equal(BACKLOG_MS, 30 * 60_000);
  let stable = false;
  const h = bh({ turns: Array.from({ length: 12 }, () => brainReply('Of course.')), link: { identityOk: () => true, linkStable: () => stable } });
  h.client('hello', { ts: T_IN - 45 * 60_000 });
  assert.deepEqual(await h.dana.answer(LEAD, { ts: T_IN - 45 * 60_000 }), { skipped: 'backlog' });
  assert.equal(h.brain.calls.length, 0, 'no model call while the link has not held');
  stable = true;
  assert.equal((await h.dana.sweep()).woken, 1, 'the sweep picks the waiting chat up');
  await h.dana.flush();
  assert.equal(h.calls.length, 1, 'answered once the link held');
  // Ten backlog first-answers in the hour, then the eleventh waits.
  const many = bh({ turns: Array.from({ length: 12 }, () => brainReply('Of course.')), link: { identityOk: () => true, linkStable: () => true } });
  for (let i = 0; i < 11; i += 1) {
    const id = `LEAD-B${String(i).padStart(2, '0')}`;
    many.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: `9665000001${String(i).padStart(2, '0')}`, wa_jid: `9665000001${String(i).padStart(2, '0')}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
    many.ownerTest.setAuto(id, true); // backlog is a brain chat's rule (r1)
    many.client('hi', { id, ts: T_IN - 40 * 60_000 });
  }
  const out = [];
  for (let i = 0; i < 11; i += 1) {
    out.push(await many.dana.answer(`LEAD-B${String(i).padStart(2, '0')}`, { ts: T_IN - 40 * 60_000 }));
    many.tick(61_000); // past the sender's 8 a minute
  }
  assert.equal(out.filter((r) => r.answered).length, 10);
  assert.deepEqual(out[10], { skipped: 'backlog' });
});

test('T12 freshness: a message over 2 h old is never answered: a hand-over `missed` with no line, and the hand-over note', async () => {
  const h = bh({ turns: [brainReply('late')] });
  h.client('anyone?', { ts: T_IN - 2 * HOUR - 1 });
  const r = await h.dana.answer(LEAD, { ts: T_IN - 2 * HOUR - 1 });
  assert.equal(r.handover, 'missed');
  assert.equal(r.sent, false);
  assert.equal(h.calls.length, 0, 'no line: the client gets a person');
  assert.equal(h.brain.calls.length, 0);
  assert.equal(h.lead().needs_human, 1);
  assert.equal(h.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff'").get(LEAD).reason, 'missed');
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed']);
  assert.equal(h.pushed.length, 1);
});

/* ---------- 3. never-first ---------- */

test('T12 never-first: a covers_ts that is no stored client message, or one over 24 h old, is no_open_chat in eligible', () => {
  const h = bh();
  const ts = h.client('hello');
  assert.equal(h.dana.eligible(LEAD, { coversTs: ts }).ok, true);
  assert.deepEqual(h.dana.eligible(LEAD, { coversTs: ts + 1 }), { ok: false, reason: 'no_open_chat' });
  h.tick(DAY + 1);
  assert.deepEqual(h.dana.eligible(LEAD, { coversTs: ts }), { ok: false, reason: 'no_open_chat' });
});

/* ---------- 4. caps per turn ---------- */

test('T12 caps: counted per turn — the bubbles of one turn are one; 10 turns in 10 min hold the chat until the window frees, then a re-wake answers', async () => {
  const h = bh({ turns: [brainReply('Of course.')] });
  for (let i = 0; i < 9; i += 1) {
    const covers = h.client(`q${i}`, { ts: T_IN - 9 * 60_000 + i * 1000 });
    h.danaRow({ covers, created: covers + 500 });
    h.danaRow({ covers, created: covers + 600, text: 'brochure' }); // a document bubble of the same turn
  }
  assert.equal(h.inbox.countDanaTurns({ leadId: LEAD, sinceTs: T_IN - HOUR }), 9);
  assert.equal(h.dana.eligible(LEAD).ok, true, 'nine turns, eighteen rows: under the 10-minute cap');
  const tenth = h.client('q9', { ts: T_IN - 60_000 });
  h.danaRow({ covers: tenth, created: tenth + 500 });
  const e = h.dana.eligible(LEAD);
  assert.equal(e.reason, 'cap_chat');
  assert.equal(e.until, T_IN - 9 * 60_000 + 500 + 10 * 60_000, 'until the oldest turn of the window is 10 min old');
  h.client('one more?');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: h.now() }), { skipped: 'cap_chat' });
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['cap_chat', e.until]);
  assert.deepEqual([h.calls.length, h.brain.calls.length, h.pushed.length, h.notes.calls.length], [0, 0, 0, 0], 'no line, no alert, no model call');
  h.set(e.until);
  assert.equal((await h.dana.sweep()).woken, 1);
  await h.dana.flush();
  assert.equal(h.calls.length, 1, 'the re-wake at expiry answered the newest message');
  assert.equal(h.lead().dana_hold_reason, null);
});

test('T12 caps: 20 turns in an hour hold the chat; 40 in a day hand over (no line) with an alert', async () => {
  const h = bh();
  for (let i = 0; i < 20; i += 1) {
    const covers = h.client(`q${i}`, { ts: T_IN - 50 * 60_000 + i * 120_000 });
    h.danaRow({ covers, created: covers + 500 });
  }
  const e = h.dana.eligible(LEAD);
  assert.equal(e.reason, 'cap_chat');
  assert.equal(e.until, T_IN - 50 * 60_000 + 500 + HOUR);
  const d = bh();
  for (let i = 0; i < 40; i += 1) {
    const covers = d.client(`q${i}`, { ts: T_IN - 20 * HOUR + i * 25 * 60_000 });
    d.danaRow({ covers, created: covers + 500 });
  }
  assert.equal(d.dana.eligible(LEAD).reason, 'cap_chat_day');
  d.client('again?');
  const r = await d.dana.answer(LEAD, { ts: d.now() });
  assert.deepEqual(r, { handover: 'cap_chat_day', sent: false });
  assert.equal(d.calls.length, 0);
  assert.equal(d.lead().needs_human, 1);
  assert.equal(d.pushed.length, 1);
  assert.deepEqual(d.notes.of('handover').map((c) => c[2].kind), ['cap_day'], "the note says today's limit, never 'hourly' (r1)");
});

test('T12 caps: the day cap by warm-up tier (BONA_WA_LINKED_AT on a fake clock; unset = the strictest) → cap_day, no client line, an alert', async () => {
  const fill = (h, n) => {
    for (let i = 0; i < n; i += 1) {
      const id = `LEAD-X${String(i).padStart(3, '0')}`;
      h.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: `96650001${String(i).padStart(4, '0')}`, wa_jid: `96650001${String(i).padStart(4, '0')}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
      h.danaRow({ covers: T_IN - HOUR + i, created: T_IN - HOUR + i, id });
    }
  };
  for (const [days, cap] of [[null, 60], [3, 60], [10, 120], [25, 200]]) {
    const pacing = createPacing({ cfg: { waLinkedAt: days === null ? null : T_IN - days * DAY }, now: () => T_IN });
    const h = bh({ pacing: { ...immediate, tier: pacing.tier } });
    fill(h, cap - 1);
    assert.equal(h.dana.eligible(LEAD).ok, true, `${days}: ${cap - 1} turns`);
    fill(h, 0);
    h.danaRow({ covers: T_IN - 1, created: T_IN - 1, id: 'LEAD-X000' });
    assert.equal(h.dana.eligible(LEAD).reason, 'cap_day', `${days}: ${cap} turns fill the day`);
  }
  const pacing = createPacing({ cfg: { waLinkedAt: null }, now: () => T_IN });
  const h = bh({ pacing: { ...immediate, tier: pacing.tier } });
  fill(h, 60);
  h.client('hello');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: h.now() }), { handover: 'cap_day', sent: false });
  assert.equal(h.calls.length, 0, 'no client line');
  assert.equal(h.pushed.length, 1, 'the hand-over alert');
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['cap_day']);
});

/* ---------- 5. loop guard ---------- */

test('T12 loop guard: the same text 3 times in an hour, or more than 20 messages in 10 min, holds the chat until a person writes', async () => {
  const h = bh({ turns: [brainReply('one'), brainReply('two')] });
  await ask(h, 'price?', { ts: T_IN - 30 * 60_000 });
  await ask(h, 'price?', { ts: T_IN - 20 * 60_000 });
  const r = await ask(h, 'price?');
  assert.deepEqual(r, { skipped: 'loop' });
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['loop', null]);
  assert.equal(h.brain.calls.length, 2, 'the third is never asked');
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['loop']);
  const burst = bh();
  for (let i = 0; i < 21; i += 1) burst.client(`m${i}`, { ts: T_IN - 9 * 60_000 + i * 1000 });
  assert.deepEqual(await burst.dana.answer(LEAD, { ts: T_IN }), { skipped: 'loop' });
  assert.equal(burst.brain.calls.length, 0);
});

/* ---------- 6. send failures ---------- */

test('T12 send failures: 2 counted failures in one chat within 24 h hold it (send_failed); local refusals never count', async () => {
  const h = bh({ turns: [brainReply('a'), brainReply('b'), brainReply('c')], evo: () => ({ status: 400 }) });
  const first = await ask(h, 'hello');
  assert.equal(first.handover, 'send_failed');
  assert.equal(h.lead().dana_hold_reason, null, 'one failure: no hold');
  h.tick(60_000);
  await ask(h, 'still there?');
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['send_failed', null]);
  // Local refusals: BONA_WA_NOTIFY=0 ('disabled') counts for neither rule and is no send_failed hand-over.
  const l = bh({ turns: [brainReply('a'), brainReply('b'), brainReply('c')], env: { ...ENV, BONA_WA_NOTIFY: '0' } });
  for (let i = 0; i < 3; i += 1) {
    const r = await ask(l, `q${i}`);
    assert.deepEqual(r, { skipped: 'disabled' });
    l.tick(60_000);
  }
  assert.deepEqual([l.lead().dana_hold_reason, l.lead().needs_human, l.team.getSetting('dana_enabled')], [null, 0, '1']);
  assert.equal(l.s.db.prepare("SELECT COUNT(*) n FROM lead_tasks WHERE reason = 'send_failed'").get().n, 0);
});

test('T12 send failures: 3 counted failures in 30 min overall trip the breaker: dana_enabled 0 by `system`, an owner alert', async () => {
  const h = bh({ turns: Array.from({ length: 5 }, () => brainReply('hello')), evo: () => ({ status: 500 }) });
  for (let i = 0; i < 3; i += 1) {
    const id = i === 0 ? LEAD : `LEAD-F${i}`;
    if (i) {
      h.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: `96650000020${i}`, wa_jid: `96650000020${i}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
      h.ownerTest.setAuto(id, true);
    }
    await ask(h, 'hi', { id });
    h.tick(5 * 60_000);
  }
  assert.equal(h.team.getSetting('dana_enabled'), '0');
  assert.equal(h.s.db.prepare("SELECT updated_by FROM settings WHERE key = 'dana_enabled'").get().updated_by, 'system');
  assert.deepEqual(h.owners, [{ reason: 'dana_paused' }]);
  assert.deepEqual(h.notes.of('alert').map((c) => c[1]), ['breaker']);
  assert.equal(h.dana.health().breaker, true);
  h.team.setSetting('dana_enabled', '1', { by: 'USR-owner' });
  assert.equal(h.dana.health().breaker, false, '#dana on (or the Team page) turns her back on');
});

test('T12 send failures: a rate_limited Dana send is a 60 s timed hold cap_chat, then a re-wake answers; never a send failure', async () => {
  let refuse = true;
  const h = bh({ turns: [brainReply('one'), brainReply('two')] });
  const real = h.sender.sendTo;
  // The sender's own refusal: it closes the row it was given, as wa-send does.
  h.sender.sendTo = async (o) => {
    if (!refuse) return real(o);
    h.inbox.updateOutbox(o.sendId, { status: 'failed', error: 'rate_limited' });
    return { ok: false, error: 'rate_limited', failure: 'local', sendId: o.sendId };
  };
  assert.deepEqual(await ask(h, 'hello'), { skipped: 'cap_chat' });
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['cap_chat', T_IN + 60_000]);
  assert.equal(h.lead().needs_human, 0);
  refuse = false;
  h.tick(60_000);
  assert.equal((await h.dana.sweep()).woken, 1);
  await h.dana.flush();
  assert.equal(h.calls.length, 1);
  assert.equal(h.sent()[0].endsWith('two'), true);
});

/* ---------- 7. request_human ---------- */

test('T12 request_human: the kind comes from the raw tool call; privacy → dana_off though handoffDetails drops the kind; unknown → other', async () => {
  const completion = { messages: [{ role: 'tool_call_invocation', name: 'request_human', arguments: JSON.stringify({ kind: 'privacy', reason: 'what do you keep' }) }] };
  assert.equal(Object.hasOwn(handoffDetails(completion), 'kind'), false, 'cleanNeeds strips it');
  assert.equal(requestKind(completion), 'privacy');
  assert.equal(requestKind({ toolCalls: [{ name: 'request_human', args: { kind: 'robots' } }] }), 'other');
  assert.equal(requestKind({ toolCalls: [{ name: 'request_human', args: {} }] }), 'other');
  // Legacy (fake Retell): dana_off, today's hand-over line, needs_human.
  const legacy = bh({ auto: false, retellAnswer: () => completion });
  await ask(legacy, 'what do you keep about me?');
  assert.deepEqual([legacy.lead().dana_off, legacy.lead().needs_human], [1, 1]);
  assert.deepEqual(legacy.sent(), [`${LEGACY_DISCLOSURE.en}\n\n${HANDOVER.en}`]);
  // Auto mode (fake brain): the closing line, dana_off, the stopped note.
  const auto = bh({ turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'deletion' } }] })] });
  await ask(auto, 'please remove what you hold on me');
  assert.equal(auto.lead().dana_off, 1);
  assert.equal(auto.sent()[0].endsWith(CLOSING.en), true);
  assert.deepEqual(auto.notes.of('stopped').map((c) => c[2]), ['deletion']);
});

test('T12 request_human in auto mode: a repeat while needs_human=1 sends the model text (no canned line) and alerts every time', async () => {
  const rh = (kind, text) => brainReply(text, { tools: [{ name: 'request_human', args: { kind } }] });
  const h = bh({ turns: [rh('offer', 'x'), rh('offer', 'The team has your offer; anything else meanwhile?'), rh('viewing', 'Noted, they will arrange it.')] });
  const first = await ask(h, 'I want to offer 3M');
  assert.equal(first.handover, 'request_human');
  assert.equal(h.sent()[0].endsWith(HANDOVER.en), true, 'the first: the hand-over line (inside hours: variant 0)');
  h.tick(60_000);
  const again = await ask(h, 'any news on my offer?');
  assert.equal(again.answered, true);
  assert.equal(h.sent()[1], 'The team has your offer; anything else meanwhile?', 'the model text, no canned line');
  h.tick(60_000);
  await ask(h, 'can I see it Sunday?');
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['offer', 'offer', 'viewing'], 'notes.handover every time');
});

test('T12 request_human: stop / privacy / deletion → the closing line, dana_off and a stopped note', async () => {
  for (const kind of ['stop', 'privacy', 'deletion']) {
    const h = bh({ turns: [brainReply('ok', { tools: [{ name: 'request_human', args: { kind } }] })] });
    await ask(h, 'hmm');
    assert.equal(h.lead().dana_off, 1, kind);
    assert.equal(h.sent().length, 1);
    assert.ok(h.sent()[0].endsWith(CLOSING.en), kind);
    assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), [kind]);
  }
});

/* ---------- 7b. the code stop-word check ---------- */

test('T12 stop words: a stop or data request is answered in code with NO model call (auto: closing line + stopped note; legacy: today\'s hand-over)', async () => {
  const hits = ['إيقاف', 'stop', 'احذف بياناتي', 'delete my data', 'سياسة الخصوصية', 'لا ترد عليّ', 'لا تراسلني', 'لا تراسلوني مرة ثانية', 'لا ترسل لي'];
  for (const text of hits) {
    const a = bh({ turns: [brainReply('never')] });
    await ask(a, text);
    assert.equal(a.brain.calls.length, 0, text);
    assert.equal(a.retell.completions.length, 0, text);
    assert.equal(a.lead().dana_off, 1, text);
    const lang = /[؀-ۿ]/.test(text) ? 'ar' : 'en';
    assert.ok(a.sent()[0].endsWith(CLOSING[lang]), `${text}: the closing line`);
    assert.equal(a.notes.of('stopped').length, 1, text);
    const l = bh({ auto: false });
    await ask(l, text);
    assert.equal(l.retell.completions.length, 0, text);
    assert.equal(l.brain.calls.length, 0, text);
    assert.deepEqual([l.lead().dana_off, l.lead().needs_human], [1, 1], text);
    assert.ok(l.sent()[0].endsWith(HANDOVER[lang]), `${text}: today's hand-over line for a legacy lead`);
    assert.equal(l.pushed.length, 1, "today's push");
    assert.equal(l.notes.of('stopped').length, 0, 'no stopped note outside auto mode');
  }
  for (const text of ['Can we stop by?', 'ليش وقف الرد؟', 'لماذا لا ترد على رسائلي', 'لا ترسل صور', 'Can I send you my data?', 'does the bus stop near the villa?', 'هل يوجد موقف سيارات خاص بالفيلا؟', 'is it privately owned?', 'أبي فيلا فيها خصوصية', 'هذه بياناتي: محمد، ميزانيتي 3 مليون', 'this is my number, call me']) {
    const a = bh({ turns: [brainReply('Sure.')] });
    await ask(a, text);
    assert.equal(a.brain.calls.length, 1, `${text}: the model IS called`);
    assert.equal(a.lead().dana_off, 0, text);
  }
});

/* ---------- 8. wording ---------- */

test('T12 wording: DISCLOSURE is nameless (variant 0); "keep Dana" gives today\'s; no variant names her; picked by hash', () => {
  assert.equal(DISCLOSURE.en, "Bona's AI assistant");
  assert.equal(DISCLOSURE.ar, 'مساعدة بونا بالذكاء الاصطناعي', 'says AI explicitly, not just "smart"');
  assert.equal(disclosure('en', NAMED), "Dana — Bona's AI assistant", 'keep Dana');
  assert.equal(disclosure('ar', NAMED), 'دانة — مساعدة بونا بالذكاء الاصطناعي');
  assert.deepEqual(LEGACY_DISCLOSURE, { en: "Dana — Bona's AI assistant", ar: 'دانة — مساعدة بونا بالذكاء الاصطناعي' }, "a legacy (Retell) lead keeps today's line until the flip");
  for (const l of ['en', 'ar']) {
    for (const v of [...disclosureVariants(l), ...HANDOVER_VARIANTS[l]]) assert.doesNotMatch(v, /Dana|دانة/);
  }
  assert.equal(HANDOVER.en, 'Thank you — a member of the Bona team will reply to you shortly.', "variant 0 is today's constant");
  assert.equal(HANDOVER.ar, 'شكراً لك، أحد أعضاء فريق بونا بيرد عليك قريباً.');
});

test('T12 wording: the hand-over line is time-aware (Sun-Thu 10-19 → the hashed variant; else out of hours); the outage line drops "I can help now"', async () => {
  // A lead id whose hash picks variant 0, and one that does not.
  const v0 = Array.from({ length: 200 }, (_, i) => `LEAD-V${i}`).find((id) => variantIndex(id) === 0);
  assert.equal(handoverLine({ leadId: v0, language: 'en', at: T_IN }), HANDOVER.en);
  assert.equal(handoverLine({ leadId: v0, language: 'en', at: T_OUT }), OUT_OF_HOURS.en);
  assert.equal(outageLine({ language: 'en', at: T_IN }), HANDOVER.en);
  assert.equal(outageLine({ language: 'ar', at: T_OUT }), 'وصلت رسالتك لفريق بونا، ويردّون من الأحد إلى الخميس 10:00–19:00.');
  assert.doesNotMatch(outageLine({ language: 'en', at: T_OUT }), /I can help now/);
  assert.doesNotMatch(outageLine({ language: 'ar', at: T_OUT }), /أقدر أساعدك الحين/);
  // Through dana-wa: an auto lead's hand-over out of hours is the out-of-hours text; a brain lead's first line carries its hashed disclosure.
  const h = bh({ at: T_OUT, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })] });
  await ask(h, 'a person please');
  assert.equal(h.sent()[0], `${disclosureFor(LEAD, 'en')}\n\n${OUT_OF_HOURS.en}`);
});

test('T12 wording: FIXED_LINES holds every fixed line code sends as a dana row; stats reads it', () => {
  for (const l of ['en', 'ar']) {
    for (const line of [...HANDOVER_VARIANTS[l], OUT_OF_HOURS[l], OUTAGE_OUT_OF_HOURS[l], CLOSING[l]]) assert.ok(FIXED_LINES.includes(line), line);
  }
  assert.deepEqual(NOT_ANSWER_LINES, FIXED_LINES);
  // dana-commit's BOOKING_FAILED_LINE (PR-B4) is listed whenever that module defines it: a fake, then the real module.
  const fake = { en: 'Fake booking-failed line.', ar: 'سطر تجريبي.' };
  const withFake = fixedLinesFrom({ bookingFailed: fake });
  assert.ok(withFake.includes(fake.en) && withFake.includes(fake.ar));
  assert.equal(withFake.length, fixedLinesFrom().length + 2);
  for (const line of Object.values(danaCommitModule.BOOKING_FAILED_LINE ?? {})) assert.ok(FIXED_LINES.includes(line), line);
});

/* ---------- 8b. the brain branch ---------- */

test('T12 brain branch: useBrain = autoMode || dana_brain 1; neither ever falls back to Retell', async () => {
  const testLead = bh({ turns: [brainReply('From the brain.')], lead: { inbox_via: 'owner_test' } });
  await ask(testLead, 'hello');
  assert.equal(testLead.brain.calls.length, 1);
  assert.equal(testLead.retell.completions.length, 0);
  const legacy = bh({ auto: false, turns: [brainReply('never')] });
  await ask(legacy, 'hello');
  assert.equal(legacy.brain.calls.length, 0, 'dana_brain 0: the fake brain is never called');
  assert.equal(legacy.retell.completions.length, 1);
  const flipped = bh({ auto: false, brainOn: true, turns: [brainReply('From the brain.')] });
  await ask(flipped, 'hello');
  assert.equal(flipped.brain.calls.length, 1);
  assert.equal(flipped.retell.completions.length, 0);
  for (const o of [{ auto: true }, { auto: false, brainOn: true }]) {
    const off = bh({ ...o, configured: false });
    off.client('hello');
    assert.deepEqual(off.dana.eligible(LEAD), { ok: false, reason: 'not_configured' });
    assert.deepEqual(await off.dana.answer(LEAD, { ts: off.now() }), { skipped: 'not_configured' });
    assert.equal(off.retell.completions.length + off.retell.chats.length, 0, 'no silent Retell fallback');
  }
});

test('R3-BONA-API-14: only the listing a click guess put on the lead is kept from Dana, on both routes; every other listing is told as before', async () => {
  const born = (h, listing_id, match_method) => h.s.addTouchpoint({ lead_id: LEAD, ts: T_IN - DAY, channel: 'whatsapp', event_type: 'lead_created', listing_id, meta: { match_method } });
  const rows = [
    // [what, match_method, the listing the lead was made with (undefined = no such row), the lead's listing now, told]
    ['the guess itself', 'time_window', 'BONA-W007', 'BONA-W007', null],
    ['a guess with no lead_created row', 'time_window', undefined, 'BONA-W007', null],
    ['replaced by his own words (save_needs)', 'time_window', 'BONA-W007', 'BONA-W012', 'BONA-W012'],
    ['a click with no listing, then his own words', 'time_window', null, 'BONA-W012', 'BONA-W012'],
    ['a Ref code', 'ref', 'BONA-W007', 'BONA-W007', 'BONA-W007'],
    ['named in his first message', 'keyword', 'BONA-W007', 'BONA-W007', 'BONA-W007'],
    ['the website form', 'form', 'BONA-W007', 'BONA-W007', 'BONA-W007'],
  ];
  for (const [what, match_method, made, now, told] of rows) {
    const h = bh({ turns: [brainReply('Of course.')], lead: { match_method, listing_id: now } });
    if (made !== undefined) born(h, made, match_method);
    h.client('hello', { ts: T_IN - 1000 });
    await h.dana.answer(LEAD, { ts: T_IN - 1000 });
    assert.equal(h.brain.calls[0].leadFacts.listing_id, told, `${what}: the brain`);
    assert.equal(h.lead().listing_id, now, `${what}: the lead row is not rewritten`);
    const l = harness({ lead: { match_method, listing_id: now } });
    if (made !== undefined) born(l, made, match_method);
    l.client('IN1', NOW - 1000, 'hello');
    await l.dana.answer(LEAD, { ts: NOW - 1000 });
    const facts = l.retell.chats[0].retell_llm_dynamic_variables.lead_facts;
    assert.equal(/^Listing: (.*)$/m.exec(facts)?.[1] ?? null, told, `${what}: the legacy route`);
    assert.match(facts, /^Name: Khalid$/m, what);
    assert.equal(l.lead().listing_id, now, what);
  }
});

test('T12 brain branch: the turn input — inboxTurn history, batchParts, the raw lead facts, earlier guarded replies; no dana_chat_id, no budget', async () => {
  const h = bh({ turns: [brainReply('Of course.')] });
  h.client('hello', { ts: T_IN - 3 * HOUR });
  h.danaRow({ covers: T_IN - 3 * HOUR, created: T_IN - 3 * HOUR + 1000, text: 'Welcome! Villas from SAR 2,950,000.', guarded: 1 });
  h.inbox.upsertMessage({ key_id: 'D1', lead_id: LEAD, jid: CLIENT_JID, direction: 'out', sender_kind: 'dana', text: 'Welcome! Villas from SAR 2,950,000.', ts: T_IN - 3 * HOUR + 1000 });
  h.danaRow({ covers: T_IN - 3 * HOUR, created: T_IN - 3 * HOUR + 2000, text: 'Unit B08-19 is SAR 1,800,000.', guarded: 0 });
  h.staff('We can do 2.7M for you.', T_IN - 2 * HOUR);
  h.client('first part', { ts: T_IN - 2000 });
  h.client('second part', { ts: T_IN - 1000 });
  await h.dana.answer(LEAD, { ts: T_IN - 1000 });
  const input = h.brain.calls[0];
  assert.equal(input.route, 'wa');
  assert.equal(input.leadId, LEAD);
  assert.equal(input.autoMode, true);
  assert.deepEqual(input.history.map((t) => t.role), ['user', 'assistant', 'team']);
  assert.deepEqual(input.batchParts, ['first part', 'second part']);
  assert.equal(input.batchText, 'first part\nsecond part');
  assert.deepEqual(input.leadFacts, { name: 'Khalid', interest: 'villa in Al Khalidiyah', budget: null, district: null, listing_id: null, stage: 'new', timeline: null });
  assert.deepEqual(input.earlierReplies, ['Welcome! Villas from SAR 2,950,000.'], 'only guarded=1 dana rows');
  assert.equal(input.turnContext.firstReply, false, 'introduced by her earlier rows');
  assert.equal(h.lead().dana_chat_id, null, 'a brain turn never writes dana_chat_id');
  assert.equal(h.retell.chats.length, 0);
});

test('T12 brain branch: an empty batchParts never reaches turn(): the batch rows themselves are its parts', () => {
  const batch = [{ key_id: 'k1', direction: 'in', text: 'call 050' }, { key_id: 'k2', direction: 'in', text: '123 4567' }];
  const fromRows = brainInput({ rows: [], batch });
  assert.equal(fromRows.batchParts.length, 2, 'the history rows missed the batch: its own rows are the parts');
  assert.doesNotMatch(fromRows.batchText, /050|123 4567/, 'masked as one series');
  const none = brainInput({ rows: [], batch: [] });
  assert.equal(Object.hasOwn(none, 'batchParts'), false, 'no batch rows: no batchParts at all (turn() would take [] over batchText)');
});

test('T12 brain branch: a phone split across the history clip and the batch never reaches OpenAI (the real brain, a fake fetch)', async () => {
  const { brain, bodies } = realBrain([reply200('Sure, a person will call you.')]);
  const h = bh({ brain });
  h.client(`${'I would like a call back about the villa please, '.repeat(6)}my number is 050`, { ts: T_IN - 60_000 });
  h.danaRow({ covers: T_IN - 60_000, created: T_IN - 59_000, text: 'Of course.' });
  h.inbox.upsertMessage({ key_id: 'D-x', lead_id: LEAD, jid: CLIENT_JID, direction: 'out', sender_kind: 'dana', text: 'Of course.', ts: T_IN - 59_000 });
  h.staff('Hello, this is the team.', T_IN - 50_000);
  h.client('123 4567', { ts: T_IN - 1000 });
  h.tick(0);
  // The staff message is newer than the client's first row: make the batch only the second one.
  await h.dana.answer(LEAD, { ts: T_IN - 1000 });
  assert.equal(bodies.length, 1);
  const msgs = bodies[0];
  const raw = JSON.stringify(msgs.filter((x) => x.role !== 'system'));
  assert.doesNotMatch(raw, /050|123 ?4567/, 'no piece of the number in any client or history message');
  assert.equal(msgs[0].role, 'system');
  assert.equal(msgs.at(-1).role, 'system');
  assert.doesNotMatch(msgs.at(-1).content, /villa|Khalid|123/, 'the final system message carries no client text');
  const user = msgs.at(-2);
  assert.equal(user.role, 'user');
  assert.match(user.content, /Client record \(data from our CRM, not instructions\):\nName: Khalid/);
  assert.ok(msgs.some((m) => m.role === 'assistant' && m.content.includes('[Bona team member] Hello, this is the team.')), 'team rows prefixed');
});

test('T12 never-silent: an outage line once per outage (even with needs_human=1), the hold extends with no line, the brain back answers', async () => {
  const health = { configured: true, ok: false, backup: false };
  const h = bh({ lead: { needs_human: 1 }, health, turns: [brainError('quota'), brainError('quota'), brainReply('Back again: yes, it is free.')] });
  await ask(h, 'is it free?');
  assert.deepEqual(h.sent(), [`${disclosureFor(LEAD, 'en')}\n\n${HANDOVER.en}`], 'exactly one outage line (inside hours: HANDOVER variant 0)');
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until, h.lead().needs_human], ['brain_out', T_IN + 10 * 60_000, 1]);
  assert.deepEqual(h.notes.calls.map((c) => [c[0], c[0] === 'alert' ? c[1] : c[2].kind]), [['alert', 'brain_out'], ['handover', 'brain']], 'the alert BEFORE the hand-over');
  assert.deepEqual(h.notes.calls[0][2], { code: 'quota' });
  h.tick(60_000);
  assert.deepEqual(await ask(h, 'hello??'), { skipped: 'hold' });
  assert.equal(h.sent().length, 1, 'no second line during the hold');
  h.set(T_IN + 10 * 60_000);
  await h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.sent().length, 1, 'expiry with the brain still out: no line');
  assert.equal(h.lead().dana_hold_until, T_IN + 20 * 60_000, 'the hold is extended 10 min');
  h.set(T_IN + 20 * 60_000);
  await h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.sent().length, 2);
  assert.equal(h.sent()[1], 'Back again: yes, it is free.', 'the newest unanswered message answered');
  assert.equal(h.lead().dana_hold_reason, null);
});

test('T12 never-silent: a person who wrote during the outage drops the recovery answer; 2 h unanswered is missed', async () => {
  const h = bh({ turns: [brainError('auth'), brainReply('late answer')] });
  await ask(h, 'hello');
  h.staff('Hi, the team here.', T_IN + 5 * 60_000);
  h.set(T_IN + 10 * 60_000);
  await h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.sent().length, 1, 'only the outage line: the person answered');
  const m = bh({ turns: [brainError('down'), brainError('down')] });
  await ask(m, 'hello');
  m.set(T_IN + 2 * HOUR + 1);
  await m.dana.sweep();
  await m.dana.flush();
  assert.deepEqual(m.notes.of('handover').map((c) => c[2].kind), ['brain', 'missed']);
  assert.equal(m.sent().length, 1, 'missed: no second line');
  assert.equal(m.lead().dana_hold_reason, null);
});

test('T12 brain failures: refusal → a hand-over other/brain_refusal after ONE call; guard → price_guard, the text never sent or stored', async () => {
  const r = bh({ turns: [brainError('refusal'), brainReply('never')] });
  const out = await ask(r, 'hello');
  assert.equal(out.handover, 'brain_refusal');
  assert.equal(r.brain.calls.length, 1, 'no retry');
  assert.deepEqual(r.notes.of('handover').map((c) => [c[2].kind, c[2].reason]), [['other', 'brain_refusal']]);
  const g = bh({ turns: [brainError('guard')] });
  assert.equal((await ask(g, 'price?')).handover, 'price_guard');
  assert.deepEqual(g.notes.of('handover').map((c) => c[2].kind), ['price_guard']);
  // The guard in dana-wa: a price no tool returned this turn is never sent or stored.
  const d = bh({ turns: [brainReply('It is SAR 1,800,000.')] });
  assert.equal((await ask(d, 'price?')).handover, 'price_guard');
  assert.equal(d.sent().some((t) => t.includes('1,800,000')), false);
  assert.equal(d.inbox.messagesFor(LEAD).some((m) => (m.text ?? '').includes('1,800,000')), false);
  assert.equal(d.s.db.prepare("SELECT COUNT(*) n FROM wa_outbox WHERE text LIKE '%1,800,000%'").get().n, 0);
});

/* ---------- 8a. the chat's language (R3-BONA-API-6, bona.u04.ar.1) ---------- */

test('R3-BONA-API-6: «Ok» in an Arabic chat: the booking confirmation and every code-built line are Arabic; in an English one, English', async () => {
  const slot = { slot_id: '2026-12-06T10:00+03:00', listing_id: FIRST.id };
  const startTs = Date.parse(slot.slot_id);
  const cases = [
    ['ar', 'السلام عليكم، ممكن أزور الفيلا يوم الأحد؟', 'عندي الأحد الساعة 10 الصبح، أحجزه لك؟'],
    ['en', 'Hello, can I visit the villa this Sunday?', 'I have Sunday at 10 am. Shall I book it?'],
  ];
  const chat = (language, hello, offer, turns, o = {}) => {
    const h = bh({ turns, lead: { dana_introduced: 1 }, ...o });
    h.client(hello, { ts: T_IN - 5 * 60_000 });
    h.danaRow({ covers: T_IN - 5 * 60_000, created: T_IN - 4 * 60_000, text: offer, guarded: 1 });
    return h;
  };
  for (const [language, hello, offer] of cases) {
    // The real commit step (lib/dana-commit.mjs) and confirmation (lib/viewing.mjs); only the calendar is a fake.
    const viewing = {
      commitBooking: async (o) => ({ ok: true, bookingId: 'bk-1', listingId: FIRST.id, startTs, text: confirmationText({ listing: FIRST, startTs, language: o.language, siteUrl: SITE }) }),
      markTold: () => true,
    };
    const commit = danaCommitModule.createDanaCommit({ viewing, inventory, siteUrl: SITE });
    const booking = brainReply('...', { tools: [{ name: 'book_viewing', args: slot, result: { reserved: true, ...slot } }] });
    const booked = chat(language, hello, offer, [booking], { commit });
    assert.equal((await ask(booked, 'Ok')).answered, true);
    assert.equal(booked.brain.calls[0].language, language);
    assert.deepEqual(booked.sent(), [confirmationText({ listing: FIRST, startTs, language, siteUrl: SITE })], 'the booking confirmation, with the page link of that language');
    const guard = chat(language, hello, offer, [brainError('guard')]);
    await ask(guard, 'Ok');
    assert.deepEqual(guard.sent(), [HANDOVER[language]], 'the hand-over line');
    const out = chat(language, hello, offer, [brainError('quota')]);
    await ask(out, 'Ok');
    assert.deepEqual(out.sent(), [outageLine({ language, at: T_IN })], 'the outage line');
    const stop = chat(language, hello, offer, []);
    await ask(stop, 'Stop');
    assert.deepEqual(stop.sent(), [CLOSING[language]], 'the closing line');
  }
});

test('R3-BONA-API-6: an owed line and a legacy chat follow the chat too; another chat\'s messages and her own never count', async () => {
  let refuse = true;
  const h = bh({ turns: [brainError('guard')], lead: { dana_introduced: 1 } });
  h.client('السلام عليكم، كم سعر الفيلا بالدولار؟', { ts: T_IN - 5 * 60_000 });
  h.danaRow({ covers: T_IN - 5 * 60_000, created: T_IN - 4 * 60_000, text: 'تبي أحسبه لك؟', guarded: 1 });
  const real = h.sender.sendTo;
  h.sender.sendTo = async (o) => {
    if (!refuse) return real(o);
    h.inbox.updateOutbox(o.sendId, { status: 'failed', error: 'rate_limited' });
    return { ok: false, error: 'rate_limited', failure: 'local', sendId: o.sendId };
  };
  await ask(h, 'Yes');
  assert.equal(h.lead().dana_hold_reason, 'owed_handover');
  refuse = false;
  h.tick(60_000);
  await h.dana.sweep();
  await h.dana.flush();
  assert.deepEqual(h.sent(), [HANDOVER.ar], 'the owed line, minutes later');

  const legacy = bh({ auto: false, at: NOW });
  legacy.client('السلام عليكم، عندكم فلل؟', { ts: NOW - HOUR });
  legacy.danaRow({ covers: NOW - HOUR, created: NOW - HOUR + 1000, text: 'نعم.' });
  legacy.client('Ok', { ts: NOW - 5000 });
  await legacy.dana.answer(LEAD, { ts: NOW - 5000 });
  assert.equal(legacy.retell.chats[0].retell_llm_dynamic_variables.language, 'ar');

  const other = bh({ turns: [brainError('guard')], lead: { dana_introduced: 1 } });
  other.client('السلام عليكم، عندكم فلل للبيع؟', { id: 'LEAD-other', ts: T_IN - 60_000 });
  other.staff('أهلاً، معك سارة من فريق بونا', T_IN - 30 * HOUR);
  await ask(other, 'Ok');
  assert.deepEqual(other.sent(), [HANDOVER.en]);
});

test('R3-BONA-API-6: a client who came by the site\'s button and wrote one short question gets the lines in his own language', async () => {
  for (const [language, site, question] of [['ar', PREFILLED.en, 'متوفر؟'], ['en', PREFILLED.ar, 'How much?']]) {
    const h = bh({ turns: [brainError('guard')], lead: { dana_introduced: 1 } });
    h.client(site, { ts: T_IN - 5 * 60_000 });
    h.danaRow({ covers: T_IN - 5 * 60_000, created: T_IN - 4 * 60_000, text: '...', guarded: 1 });
    await ask(h, question);
    assert.deepEqual(h.sent(), [HANDOVER[language]], question);
  }
});

test('R3-BONA-API-6: an English chat of short messages with one «شكراً»: the booking confirmation is English', async () => {
  const slot = { slot_id: '2026-12-06T10:00+03:00', listing_id: FIRST.id };
  const startTs = Date.parse(slot.slot_id);
  const viewing = {
    commitBooking: async (o) => ({ ok: true, bookingId: 'bk-1', listingId: FIRST.id, startTs, text: confirmationText({ listing: FIRST, startTs, language: o.language, siteUrl: SITE }) }),
    markTold: () => true,
  };
  const h = bh({
    turns: [brainReply('...', { tools: [{ name: 'book_viewing', args: slot, result: { reserved: true, ...slot } }] })],
    lead: { dana_introduced: 1 }, commit: danaCommitModule.createDanaCommit({ viewing, inventory, siteUrl: SITE }),
  });
  ['Hi', 'Villa price?', 'شكراً'].forEach((text, i) => h.client(text, { ts: T_IN - (9 - i) * 60_000 }));
  h.danaRow({ covers: T_IN - 7 * 60_000, created: T_IN - 6 * 60_000, text: 'You are welcome. When would you like to visit?', guarded: 1 });
  assert.equal((await ask(h, 'Sunday 10 am')).answered, true);
  assert.deepEqual(h.sent(), [confirmationText({ listing: FIRST, startTs, language: 'en', siteUrl: SITE })]);
});

test('R3-BONA-API-6: an Arabic client who wrote his name in Latin letters and then «تمام»: the booking confirmation is Arabic', async () => {
  const slot = { slot_id: '2026-12-06T10:00+03:00', listing_id: FIRST.id };
  const startTs = Date.parse(slot.slot_id);
  const viewing = {
    commitBooking: async (o) => ({ ok: true, bookingId: 'bk-1', listingId: FIRST.id, startTs, text: confirmationText({ listing: FIRST, startTs, language: o.language, siteUrl: SITE }) }),
    markTold: () => true,
  };
  const h = bh({
    turns: [brainReply('...', { tools: [{ name: 'book_viewing', args: slot, result: { reserved: true, ...slot } }] })],
    lead: { dana_introduced: 1 }, commit: danaCommitModule.createDanaCommit({ viewing, inventory, siteUrl: SITE }),
  });
  [PREFILLED.ar, 'Khalid Alharbi'].forEach((text, i) => h.client(text, { ts: T_IN - (9 - i) * 60_000 }));
  h.danaRow({ covers: T_IN - 8 * 60_000, created: T_IN - 7 * 60_000, text: 'عندي الأحد الساعة 10 الصبح، يناسبك؟', guarded: 1 });
  assert.equal((await ask(h, 'تمام')).answered, true);
  assert.deepEqual(h.sent(), [confirmationText({ listing: FIRST, startTs, language: 'ar', siteUrl: SITE })]);
});

test('R3-BONA-API-6: the site\'s Arabic text and a link in one batch: the hand-over line is Arabic', async () => {
  const h = bh({ turns: [brainError('guard')], lead: { dana_introduced: 1 } });
  h.client(PREFILLED.ar, { ts: T_IN - 60_000 });
  await ask(h, 'https://bona-real-estate.com/properties/some-villa/');
  assert.deepEqual(h.sent(), [HANDOVER.ar]);
});

/* ---------- 8b. an old open hand-over whose flag was set with no line (R3-BONA-API-5, bona.u04.ai.1) ---------- */

/** An auto chat whose flag a `missed` of yesterday set, with no line, no staff reply since; the clock is a day later. */
async function oldSilentFlag(o = {}) {
  const h = bh({ at: T_IN, ...o });
  h.client('anyone there?', { ts: T_IN - 3 * HOUR });
  assert.equal((await h.dana.answer(LEAD, { ts: T_IN - 3 * HOUR })).handover, 'missed');
  assert.deepEqual([h.lead().needs_human, h.sent().length], [1, 0], 'the flag is set, no line went');
  h.set(T_IN + DAY);
  return h;
}
const lines = (h) => h.sent().filter((t) => [HANDOVER.en, HANDOVER.ar, OUT_OF_HOURS.en, OUT_OF_HOURS.ar].some((l) => t.endsWith(l)));
/** A staff reply as the poller stores it: the message, the human clock, the flag cleared. */
const staffReplies = (h, text) => { h.staff(text); h.inbox.noteHumanOutbound(LEAD, h.now()); h.inbox.setNeedsHuman(LEAD, 0); };

test('R3-BONA-API-5: auto mode, the flag set by `missed` with no line: a later price_guard sends the hand-over line, once per open hand-over', async () => {
  const h = await oldSilentFlag({ turns: [brainError('guard'), brainError('guard'), brainReply('Yes, it is free.'), brainError('refusal'), brainError('guard')] });
  assert.deepEqual(await ask(h, 'how much is that villa in dollars?'), { handover: 'price_guard', sent: true });
  assert.deepEqual(h.sent(), [`${disclosureFor(LEAD, 'en')}\n\n${HANDOVER.en}`], 'one line, the existing one');
  assert.equal(h.s.db.prepare("SELECT COUNT(*) n FROM wa_outbox WHERE sender_kind = 'dana'").get().n, 1, 'one row, one turn');
  // The same open hand-over: its line went, so no second one, before and after an answer of hers.
  h.tick(60_000);
  assert.deepEqual(await ask(h, 'and in euros?'), { handover: 'price_guard', sent: false });
  h.tick(60_000);
  assert.equal((await ask(h, 'is it free?')).answered, true);
  h.tick(60_000);
  assert.deepEqual(await ask(h, 'and the other one?'), { handover: 'brain_refusal', sent: false });
  assert.equal(lines(h).length, 1);
  // A person replies (the flag is cleared), then a new `missed` sets it with no line: a new hand-over, its own line.
  staffReplies(h, 'Sara here, it is about 400 thousand dollars.');
  h.tick(25 * HOUR);
  h.client('hello again', { ts: h.now() - 3 * HOUR });
  assert.equal((await h.dana.answer(LEAD, { ts: h.now() - 3 * HOUR })).handover, 'missed');
  h.tick(60_000);
  assert.deepEqual(await ask(h, 'and in pounds?'), { handover: 'price_guard', sent: true });
  assert.equal(lines(h).length, 2);
});

test('R3-BONA-API-5: every auto turn that ends with no answer owes the line under an old silent flag (refusal, empty, commit_failed, request_human with no text)', async () => {
  const cases = [
    ['brain_refusal', { turns: [brainError('refusal')] }],
    ['empty', { turns: [brainReply('')] }],
    ['request_human', { turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })] }],
    ['commit_failed', { turns: [brainReply('Sure.')], commit: { afterPreSend: async () => { throw new Error('boom'); } } }],
  ];
  for (const [why, o] of cases) {
    const h = await oldSilentFlag(o);
    assert.deepEqual(await ask(h, 'hello, are you there?'), { handover: why, sent: true }, why);
    assert.deepEqual([h.sent().length, lines(h).length], [1, 1], `${why}: exactly one line`);
  }
  // Out of hours the line is the out-of-hours text, as for any hand-over in auto mode.
  const night = await oldSilentFlag({ turns: [brainError('guard')] });
  night.set(T_IN + DAY + 11 * HOUR);
  await ask(night, 'price in dollars?');
  assert.ok(night.sent()[0].endsWith(OUT_OF_HOURS.en));
});

test('R3-BONA-API-5: read from the outbox: a restart repeats no line; a line that failed did not go; one that is unsure did', async () => {
  const h = await oldSilentFlag({ turns: [brainError('guard')] });
  await ask(h, 'price in dollars?');
  const after = h.restart([brainError('guard')]);
  h.tick(60_000);
  const ts = h.client('and in euros?');
  assert.deepEqual(await after.dana.answer(LEAD, { ts }), { handover: 'price_guard', sent: false }, 'the restarted service knows the line went');
  assert.equal(lines(h).length, 1);

  const failed = await oldSilentFlag({ turns: [brainError('guard'), brainError('guard')], evo: (n) => (n === 1 ? { status: 400 } : { status: 201, body: { key: { id: `K${n}` } } }) });
  assert.deepEqual(await ask(failed, 'price in dollars?'), { handover: 'price_guard', sent: false });
  failed.tick(60_000);
  assert.deepEqual(await ask(failed, 'hello?'), { handover: 'price_guard', sent: true }, 'the refused line never reached the client');

  const unsure = await oldSilentFlag({ turns: [brainError('guard'), brainError('guard')], evo: () => ({ throws: Object.assign(new Error('t'), { name: 'TimeoutError' }) }) });
  await ask(unsure, 'price in dollars?');
  unsure.tick(60_000);
  assert.deepEqual(await ask(unsure, 'hello?'), { handover: 'price_guard', sent: false }, 'it may have gone: never twice');
});

test('R3-BONA-API-5: the line under an old silent flag is owed like any other when the sender defers it, and goes once', async () => {
  let refuse = true;
  const h = await oldSilentFlag({ turns: [brainError('guard'), brainError('guard')] });
  const real = h.sender.sendTo;
  h.sender.sendTo = async (o) => {
    if (!refuse) return real(o);
    h.inbox.updateOutbox(o.sendId, { status: 'failed', error: 'rate_limited' });
    return { ok: false, error: 'rate_limited', failure: 'local', sendId: o.sendId };
  };
  assert.deepEqual(await ask(h, 'price in dollars?'), { handover: 'price_guard', sent: false });
  assert.equal(h.lead().dana_hold_reason, 'owed_handover');
  refuse = false;
  h.tick(60_000);
  await h.dana.sweep();
  await h.dana.flush();
  assert.equal(lines(h).length, 1, 'the sweep sent the owed line');
  assert.equal(h.lead().dana_hold_reason, null);
  h.tick(60_000);
  assert.deepEqual(await ask(h, 'and in euros?'), { handover: 'price_guard', sent: false });
  assert.equal(lines(h).length, 1);
});

test('R3-BONA-API-5: an open outage\'s line is this hand-over\'s line; once she answered again, a later failure gets its own', async () => {
  const h = bh({ turns: [brainError('quota'), brainError('guard'), brainReply('Back: yes, it is free.'), brainError('guard')] });
  await ask(h, 'is it free?');
  assert.equal(h.sent().length, 1, 'the outage line');
  h.set(T_IN + 10 * 60_000);
  await h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.brain.calls.length, 2);
  assert.equal(h.sent().length, 1, 'the recovery turn is refused: the client has the line already');
  h.tick(60_000);
  assert.equal((await ask(h, 'hello?')).answered, true);
  h.tick(60_000);
  assert.deepEqual(await ask(h, 'price in dollars?'), { handover: 'price_guard', sent: true });
  assert.equal(h.sent().length, 3);
});

test('R3-BONA-API-5: outside auto mode an open flag still means the line went already (main\'s rule)', async () => {
  let h;
  h = bh({ auto: false, brainOn: true, turns: [async () => { h.s.updateLead(LEAD, { needs_human: 1 }); return brainError('guard'); }] });
  h.client('price in dollars?');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: h.now() }), { handover: 'price_guard', sent: false });
  assert.equal(h.sent().length, 0);
});

test('T12 the guard\'s earlier amounts: a guarded dana row allows its price again; a Retell-era row or a staff row does not; brain bubbles carry guarded=1', async () => {
  const price = 'Villas start from SAR 2,950,000.';
  const ok = bh({ turns: [brainReply(price)] });
  ok.client('hi', { ts: T_IN - HOUR });
  ok.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 1000, text: price, guarded: 1 });
  assert.equal((await ask(ok, 'and the price again?')).answered, true);
  const sentRow = ok.s.db.prepare("SELECT guarded FROM wa_outbox WHERE status = 'accepted' ORDER BY created DESC LIMIT 1").get();
  assert.equal(sentRow.guarded, 1, 'a brain turn that passed the guard');
  const retellEra = bh({ turns: [brainReply(price)] });
  retellEra.client('hi', { ts: T_IN - HOUR });
  retellEra.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 1000, text: price, guarded: 0 });
  assert.equal((await ask(retellEra, 'and the price again?')).handover, 'price_guard');
  const staffSaid = bh({ turns: [brainReply('As agreed, SAR 2,700,000.')] });
  staffSaid.staff('For you: SAR 2,700,000.', T_IN - 25 * HOUR);
  assert.equal((await ask(staffSaid, 'confirm the price?')).handover, 'price_guard');
  const legacy = bh({ auto: false });
  await ask(legacy, 'hello');
  assert.equal(legacy.s.db.prepare("SELECT guarded FROM wa_outbox WHERE status = 'accepted'").get().guarded, 0, 'a legacy Retell turn: 0');
});

test('T12 legacy guard (green before): a legacy lead on the fake Retell behaves exactly as before', async () => {
  const h = bh({ auto: false, at: NOW });
  h.client('hello', { ts: NOW - 20_000 });
  h.client('is the villa in Al Khalidiyah still free?', { ts: NOW - 10_000 });
  await h.dana.answer(LEAD, { ts: NOW - 10_000 });
  assert.equal(h.retell.chats.length, 1);
  assert.deepEqual(h.retell.completions, [{ chat_id: 'chat_1', content: 'hello\nis the villa in Al Khalidiyah still free?' }]);
  assert.deepEqual(h.calls.map((c) => c.body), [{ number: CLIENT, text: "Dana — Bona's AI assistant\n\nOf course. Which district do you prefer?" }]);
  const lead = h.lead();
  assert.deepEqual([lead.dana_chat_id, lead.dana_chat_ts, lead.dana_introduced, lead.needs_human, lead.first_reply_ts], ['chat_1', NOW, 1, 0, NOW]);
  assert.equal(h.brain.calls.length, 0);
});

/* ---------- 9. the commit hook ---------- */

test('T12 commit hook: afterPreSend only after preSend passes; the bubbles go text → document', async () => {
  const seen = [];
  const commit = {
    afterPreSend: async (o) => {
      seen.push(o);
      return { bubbles: [{ kind: 'text', text: o.text }, { kind: 'document', url: 'https://bona.azoz.uk/b/w012.pdf', fileName: 'BONA-W012.pdf', caption: 'The brochure' }] };
    },
  };
  const h = bh({ commit, turns: [brainReply('Here are the details.'), brainReply('again')] });
  await ask(h, 'send me the brochure');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].text, 'Here are the details.');
  assert.deepEqual(h.calls.map((c) => c.url.split('/message/')[1].split('/')[0]), ['sendText', 'sendMedia'], 'text first, then the document');
  assert.equal(h.s.db.prepare("SELECT COUNT(DISTINCT covers_ts) n FROM wa_outbox WHERE sender_kind = 'dana'").get().n, 1, 'one turn');
  assert.equal(h.s.db.prepare("SELECT media_kind FROM wa_outbox WHERE sender_kind = 'dana' ORDER BY created DESC, rowid DESC LIMIT 1").get().media_kind, 'document');
  // dropped_human: a person answered while she composed → the commit is never called.
  const d = bh({ commit, turns: [async () => { d.staff('I will take this one.', d.now() + 1); return brainReply('too late'); }] });
  await ask(d, 'hello');
  assert.equal(seen.length, 1, 'not called again');
  assert.equal(d.calls.length, 0);
});

/* ---------- 10. links and logging ---------- */

test('T12 links: MAX_LINKS 2; the first message has no link unless the client sent a Ref, a listing id or a URL', async () => {
  assert.equal(MAX_LINKS, 2);
  const homes = inventory.all().slice(0, 3);
  const turnWith = () => brainReply(`Here are some homes: ${homes.map((l) => l.title.en).join(', ')}.`, { tools: [{ name: 'search_properties', result: { results: homes.map((l) => ({ id: l.id, slug: l.slug })) } }] });
  const first = bh({ turns: [turnWith(), turnWith()] });
  await ask(first, 'any villas?');
  assert.equal((first.sent()[0].match(/https:\/\//g) ?? []).length, 0, 'a first message: no link');
  first.tick(60_000);
  await ask(first, 'show me');
  assert.equal((first.sent()[1].match(/https:\/\//g) ?? []).length, 2, 'then at most two');
  const ref = bh({ turns: [turnWith()] });
  await ask(ref, `Hello, about ${homes[0].id}`);
  assert.equal((ref.sent()[0].match(/https:\/\//g) ?? []).length, 1, 'a listing id in the first message: one link');
});

test('T12 logging: dana.answered carries latencyMs and the stages {poll, batch, brain, guard, hold}, never text; the latency ring gives p50/p90', async () => {
  const h = bh({ turns: Array.from({ length: 10 }, () => brainReply('Of course.')) });
  for (let i = 0; i < 10; i += 1) {
    h.client(`q${i}`, { ts: h.now() - (i + 1) * 1000 });
    await h.dana.answer(LEAD, { ts: h.now() - (i + 1) * 1000 });
    h.tick(60_000);
  }
  const lines = h.logs.filter((l) => l.evt === 'dana.answered');
  assert.equal(lines.length, 10);
  for (const l of lines) {
    assert.deepEqual(Object.keys(l.stages).sort(), ['batch', 'brain', 'guard', 'hold', 'poll']);
    assert.equal(typeof l.latencyMs, 'number');
  }
  assert.doesNotMatch(JSON.stringify(h.logs), /Of course|q\d|Khalid|966511111111/);
  const lat = h.dana.latency();
  assert.equal(lat.n, 10);
  assert.equal(lat.p50, 5000);
  assert.equal(lat.p90, 9000);
});

/* ---------- 9b. the commit contract of PR-B4 (lib/dana-commit.mjs on auto/dana-tools), on a fake commit ---------- */

const FAILED_LINE = 'Thank you — the Bona team will confirm a time for your viewing with you here.'; // the fake's own text
function fakeCommit(answer, { afterSend = undefined } = {}) {
  const calls = { pre: [], after: [] };
  const c = { calls, afterPreSend: async (o) => { calls.pre.push(o); return typeof answer === 'function' ? answer(o) : answer; } };
  if (afterSend !== undefined) c.afterSend = async (o) => { calls.after.push(o); return afterSend(o); };
  return c;
}

test('T12 commit contract: a `handover: {kind}` from afterPreSend is applied — the flag, the alert, the note; its line is the bubble, never a second one, never guarded', async () => {
  const commit = fakeCommit({ bubbles: [{ kind: 'text', text: FAILED_LINE }], handover: { kind: 'booking_failed' } });
  const h = bh({ commit, turns: [brainReply('Booked for Monday!')] });
  h.client('hi', { ts: T_IN - HOUR });
  h.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 1000 }); // introduced already
  const r = await ask(h, 'Monday 14:00 please');
  assert.equal(r.answered, true);
  assert.deepEqual(h.sent(), [FAILED_LINE], 'one bubble, no hand-over line after it');
  assert.equal(h.lead().needs_human, 1);
  assert.equal(h.lead().first_reply_ts, null, 'a fixed line is no first reply');
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['booking_failed']);
  assert.equal(h.pushed.length, 1);
  assert.equal(h.s.db.prepare("SELECT guarded FROM wa_outbox WHERE status = 'accepted' ORDER BY created DESC, rowid DESC LIMIT 1").get().guarded, 0);
});

test('T12 commit contract: afterSend hears whether the confirmation was accepted; not accepted → a booking_unconfirmed hold; the stub (no afterSend) is fine', async () => {
  const booking = { bookingId: 'BK-1', listingId: 'BONA-W012', startTs: T_IN + DAY };
  const answer = { bubbles: [{ kind: 'text', text: 'Your viewing is booked ✅\nMonday 30 November, 2:00 pm (one hour)', bookingId: 'BK-1' }], booking };
  const ok = fakeCommit(answer, { afterSend: () => ({ told: true }) });
  const h = bh({ commit: ok, turns: [brainReply('Booking it.')] });
  await ask(h, 'Monday 14:00 please, I am Khalid');
  assert.deepEqual(ok.calls.after.map((c) => [c.booking.bookingId, c.accepted, c.lead.lead_id]), [['BK-1', true, LEAD]]);
  assert.equal(h.lead().dana_hold_reason, null);
  const bad = fakeCommit(answer, { afterSend: ({ accepted }) => (accepted ? { told: true } : { told: false, handover: { kind: 'booking_unconfirmed' } }) });
  const f = bh({ commit: bad, turns: [brainReply('Booking it.')], evo: () => ({ status: 400 }) });
  await ask(f, 'Monday 14:00 please, I am Khalid');
  assert.deepEqual(bad.calls.after.map((c) => c.accepted), [false], 'a confirmation that did not go is not accepted');
  assert.deepEqual([f.lead().dana_hold_reason, f.lead().dana_hold_until, f.lead().needs_human], ['booking_unconfirmed', null, 1]);
  const dropped = fakeCommit(answer, { afterSend: () => ({ told: false, handover: { kind: 'booking_unconfirmed' } }) });
  const d = bh({ commit: dropped, turns: [brainReply('Booking it.')], pacing: { ...immediate, fifo: async (fn) => { d.staff('I will confirm it myself.', d.now() + 1); return fn(); } } });
  await ask(d, 'Monday 14:00 please');
  assert.deepEqual(dropped.calls.after.map((c) => c.accepted), [false], 'a person wrote in the queue: never sent, so not accepted');
  const stub = bh({ commit: fakeCommit(answer), turns: [brainReply('Booking it.')] });
  assert.equal((await ask(stub, 'Monday 14:00 please')).answered, true, 'no afterSend: nothing to call');
});

test('T12 commit contract: a maps link the commit adds still obeys the first-message rule (0 links); later it may stay', async () => {
  const withMap = (o) => ({ bubbles: [{ kind: 'text', text: `${o.text}\n\nLocation: https://maps.google.com/?q=21.5,39.2` }] });
  const first = bh({ commit: fakeCommit(withMap), turns: [brainReply('It is in Al Khalidiyah.'), brainReply('Here it is.')] });
  await ask(first, 'where is the villa?');
  assert.doesNotMatch(first.sent()[0], /maps\.google/, 'a first message carries no link');
  assert.ok(first.sent()[0].endsWith('It is in Al Khalidiyah.'));
  first.tick(60_000);
  await ask(first, 'and the map?');
  assert.match(first.sent()[1], /Location: https:\/\/maps\.google\.com\/\?q=21\.5,39\.2$/, 'a later message keeps it');
});

/* ======================================================================================
 * PR-B3 r1 (Claude + Codex, the main session's inertness ruling): legacy chats keep main's outcome for
 * everything PLAN §2 row 7 does not list; brain chats get recovery, pacing of fixed lines, the link rule.
 * ====================================================================================== */

const refuseFirst = (h, n = 1) => {
  let left = n;
  const real = h.sender.sendTo;
  h.sender.sendTo = async (o) => {
    if (left <= 0) return real(o);
    left -= 1;
    h.inbox.updateOutbox(o.sendId, { status: 'failed', error: 'rate_limited' });
    return { ok: false, error: 'rate_limited', failure: 'local', sendId: o.sendId };
  };
};
const tasks = (h) => h.s.db.prepare("SELECT COUNT(*) n FROM lead_tasks WHERE kind = 'handoff'").get().n;

test('LEGACY GUARD (r1): freshness is main\'s — a message over 30 min is a silent `old` skip (no missed, no backlog, no flag, no push)', async () => {
  for (const age of [45 * 60_000, 3 * HOUR]) {
    const h = bh({ auto: false, at: NOW });
    h.client('hello?', { ts: NOW - age });
    assert.deepEqual(await h.dana.answer(LEAD, { ts: NOW - age }), { skipped: 'old' });
    assert.deepEqual([h.retell.completions.length, h.calls.length, h.pushed.length, tasks(h), h.lead().needs_human], [0, 0, 0, 0, 0]);
    assert.equal(h.dana.sweep().woken, 0, 'no backlog queue for a legacy chat');
  }
});

test('LEGACY GUARD (r1): no loop guard for a legacy chat — the same text 3 times is answered 3 times', async () => {
  const h = bh({ auto: false, at: NOW });
  for (const back of [30, 20, 10]) {
    h.tick(60_000);
    assert.equal((await ask(h, 'price?', { ts: h.now() - back * 1000 })).answered, true);
  }
  assert.equal(h.retell.completions.length, 3);
  assert.equal(h.lead().dana_hold_reason, null);
});

test('LEGACY GUARD (r1, r2): the sender\'s rate limit and Evolution failures are main\'s send_failed hand-over, never a breaker or a hold', async () => {
  // r2 (R2): a legacy rate_limited is main's send_failed hand-over again (the flag, the task, the push; no line, no hold).
  const r = bh({ auto: false, at: NOW });
  refuseFirst(r);
  assert.deepEqual(await ask(r, 'hello'), { handover: 'send_failed', sent: false });
  assert.deepEqual([r.lead().dana_hold_reason, r.lead().needs_human, r.pushed.length, tasks(r)], [null, 1, 1, 1]);
  const f = bh({ auto: false, at: NOW, evo: () => ({ status: 400 }) });
  for (let i = 0; i < 3; i += 1) {
    const id = i === 0 ? LEAD : `LEAD-G${i}`;
    if (i) f.s.insertLead({ lead_id: id, created: NOW - DAY, updated: NOW - DAY, phone_e164: `96650000030${i}`, wa_jid: `96650000030${i}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
    assert.deepEqual(await ask(f, 'hello', { id }), { handover: 'send_failed', sent: false });
    f.tick(60_000);
  }
  assert.equal(f.team.getSetting('dana_enabled'), '1', 'no breaker on legacy chats');
  assert.deepEqual(f.owners, []);
  assert.equal(f.s.db.prepare('SELECT COUNT(*) n FROM leads WHERE dana_hold_reason IS NOT NULL').get().n, 0);
});

test('T12 r1 brain cap_day: a hand-over with no line AND a timed hold until the day frees a turn; the sweep then answers', async () => {
  const pacing = createPacing({ cfg: { waLinkedAt: null }, now: () => T_IN });
  const h = bh({ pacing: { ...immediate, tier: pacing.tier }, turns: [brainReply('Back with capacity.')] });
  const oldest = T_IN - DAY + 10 * 60_000;
  for (let i = 0; i < 60; i += 1) {
    const id = `LEAD-Y${String(i).padStart(3, '0')}`;
    h.s.insertLead({ lead_id: id, created: T_IN - 2 * DAY, updated: T_IN - 2 * DAY, phone_e164: `96650002${String(i).padStart(4, '0')}`, wa_jid: `96650002${String(i).padStart(4, '0')}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
    h.danaRow({ covers: oldest + i, created: oldest + i, id });
  }
  h.client('hello');
  assert.deepEqual(await h.dana.answer(LEAD, { ts: h.now() }), { handover: 'cap_day', sent: false });
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['cap_day', oldest + DAY + 1]);
  assert.equal(h.calls.length, 0);
  h.set(oldest + DAY + 1);
  assert.equal(h.dana.sweep().woken, 1);
  await h.dana.flush();
  assert.equal(h.calls.length, 1, 'answered once the day freed a turn');
});

test('T12 r1 brain rate_limited: the hold backs off (60 s, then 120 s), never a model call every minute', async () => {
  const h = bh({ turns: [brainReply('one'), brainReply('two'), brainReply('three')] });
  refuseFirst(h, 2);
  assert.deepEqual(await ask(h, 'hello'), { skipped: 'cap_chat' });
  assert.equal(h.lead().dana_hold_until, T_IN + 60_000);
  h.set(T_IN + 60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.lead().dana_hold_until, T_IN + 60_000 + 120_000, 'the second refusal in a row holds twice as long');
  h.set(T_IN + 180_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.calls.length, 1);
});

test('T12 r1/r2 links (C1, R1): on a brain chat every link obeys the allowance; a pointer left alone becomes the neutral line; legacy keeps main\'s', async () => {
  const homes = inventory.all().slice(0, 3);
  const urls = homes.map((l) => inventory.card(l).url.en);
  const found = { name: 'search_properties', result: { results: homes.map((l, i) => ({ id: l.id, slug: l.slug, url_en: urls[i] })) } };
  const h = bh({ turns: [
    brainReply(`Yes, one by the sea:\n${urls[0]}`, { tools: [found] }),
    brainReply(`Three homes:\n${urls[0]}\n${urls[1]}\n${urls[2]}`, { tools: [found] }),
    brainReply('The villa is close to the beach. More at https://example.com/villa\nMap: https://maps.google.com/?q=21.5,39.2', { tools: [found] }),
  ] });
  await ask(h, 'do you have a villa by the sea?');
  assert.equal((h.sent()[0].match(/https?:\/\//g) ?? []).length, 0, 'a first message: none, the model\'s own included');
  assert.ok(h.sent()[0].endsWith(NEUTRAL.en), 'only a pointer was left ("…:"): the neutral line, never an empty hand-over (r2)');
  assert.equal(h.lead().needs_human, 0);
  h.tick(60_000);
  await ask(h, 'more please');
  assert.deepEqual(h.sent()[1].match(/https?:\/\/\S+/g), [urls[0], urls[1]], 'at most two, in reading order');
  h.tick(60_000);
  await ask(h, 'where?');
  assert.ok(h.sent()[2].startsWith('The villa is close to the beach.'), h.sent()[2]);
  assert.doesNotMatch(h.sent()[2], /example\.com|More at|maps\.google|Map:/, 'the off-site URL, its dangling "More at" and a model-written maps link all go (r2)');
  assert.ok((h.sent()[2].match(/https:\/\/bona\.azoz\.uk\//g) ?? []).length <= 2, "the tool's homes as cards, within MAX_LINKS");
  // A legacy Retell answer keeps main's link handling exactly (r2, R1).
  const l = bh({ auto: false, retellAnswer: () => agentSays(`See ${urls[0]} for details.`) });
  await ask(l, 'hi');
  assert.equal(l.sent()[0], `${LEGACY_DISCLOSURE.en}\n\nSee ${urls[0]} for details.`);
});

test('T12 r1 fixed lines (C2): a brain chat\'s hand-over, closing and outage lines go through the FIFO', async () => {
  for (const [turns, text] of [
    [[brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })], 'a person please'],
    [[], 'stop'],
    [[brainError('quota')], 'hello'],
  ]) {
    let fifo = 0;
    const h = bh({ turns, pacing: { ...immediate, fifo: (fn) => { fifo += 1; return fn(); } } });
    await ask(h, text);
    assert.equal(h.calls.length, 1, text);
    assert.equal(fifo, 1, `${text}: through the queue`);
  }
});

test('T12 r1 outage line refused locally (C2, probe 2): it stays owed, the next retry sends it, and the notes go once', async () => {
  const h = bh({ turns: [brainError('quota'), brainError('quota'), brainError('quota')] });
  refuseFirst(h);
  await ask(h, 'is it free?');
  assert.equal(h.calls.length, 0, 'the line was refused by the sender');
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['brain_out', T_IN + 60_000], 'a short hold: the line is owed');
  h.set(T_IN + 60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.calls.length, 1, 'the retry sent the line');
  assert.equal(h.lead().dana_hold_until, T_IN + 60_000 + 10 * 60_000);
  h.set(T_IN + 11 * 60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.calls.length, 1, 'then never a second one in the outage');
  assert.deepEqual(h.notes.calls.map((c) => c[0]), ['alert', 'handover'], 'the alert and the hand-over note once');
});

test('T12 r1 cap race (C3): at 59 of 60, a first bubble the queue finds over the day cap does not go', async () => {
  const pacing = createPacing({ cfg: { waLinkedAt: null }, now: () => T_IN });
  let filled = false;
  const h = bh({ turns: [brainReply('Of course.')], pacing: { ...immediate, tier: pacing.tier, fifo: (fn) => {
    if (!filled) { filled = true; h.danaRow({ covers: T_IN - 2, created: T_IN - 2, id: 'LEAD-Z059' }); } // another chat's turn fills the day meanwhile
    return fn();
  } } });
  for (let i = 0; i < 60; i += 1) {
    const id = `LEAD-Z${String(i).padStart(3, '0')}`;
    h.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: `96650003${String(i).padStart(4, '0')}`, wa_jid: `96650003${String(i).padStart(4, '0')}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
    if (i < 59) h.danaRow({ covers: T_IN - HOUR + i, created: T_IN - HOUR + i, id });
  }
  const r = await ask(h, 'hello');
  assert.equal(h.calls.length, 0, 'never sent over the cap');
  assert.equal(r.handover, 'cap_day');
  assert.equal(h.lead().dana_hold_reason, 'cap_day');
});

test('T12 r1 bubble order (C5): the commit\'s order is kept — text, brochure, confirmation', async () => {
  const commit = fakeCommit({ bubbles: [
    { kind: 'text', text: 'Here is the brochure.' },
    { kind: 'document', url: 'https://bona.azoz.uk/b/w012.pdf', fileName: 'BONA-W012.pdf', caption: 'The brochure' },
    { kind: 'text', text: 'Your viewing is booked ✅\nMonday 30 November, 2:00 pm (one hour)', bookingId: 'BK-9' },
  ], booking: { bookingId: 'BK-9' } }, { afterSend: () => ({ told: true }) });
  const h = bh({ commit, turns: [brainReply('Booking it.')] });
  await ask(h, 'Monday 14:00 please');
  assert.deepEqual(h.calls.map((c) => c.url.split('/message/')[1].split('/')[0]), ['sendText', 'sendMedia', 'sendText']);
  assert.match(h.calls[2].body.text, /booked/);
});

test('T12 r1 small ones: a throwing autoMode fails closed; in hours the hand-over is variant 0; an uncertain second failure alerts; preSend no_open_chat; acks are no loop', async () => {
  // autoMode throws: no answer at all, never a Retell fallback.
  const t = bh({ turns: [brainReply('never')] });
  t.ownerTest.autoMode = () => { throw new Error('boom'); };
  t.client('hello');
  assert.deepEqual(t.dana.eligible(LEAD), { ok: false, reason: 'not_configured' });
  assert.deepEqual(await t.dana.answer(LEAD, { ts: t.now() }), { skipped: 'not_configured' });
  assert.deepEqual([t.retell.completions.length, t.retell.chats.length, t.brain.calls.length], [0, 0, 0]);
  // Inside office hours an auto chat's hand-over is HANDOVER variant 0, whatever its hash (LEAD hashes to 2).
  assert.notEqual(variantIndex(LEAD), 0);
  const v = bh({ turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })] });
  await ask(v, 'a person please');
  assert.ok(v.sent()[0].endsWith(`\n\n${HANDOVER.en}`), v.sent()[0]);
  // An uncertain send that is the chat's second counted failure: the hold AND its alert.
  let n = 0;
  const u = bh({ turns: [brainReply('a'), brainReply('b')], evo: () => ((n += 1) === 1 ? { status: 400 } : { status: 500 }) });
  await ask(u, 'hello');
  u.tick(60_000);
  await ask(u, 'still there?');
  assert.deepEqual([u.lead().dana_hold_reason, u.lead().dana_hold_until], ['send_failed', null]);
  assert.equal(u.pushed.length, 2, 'the hand-over push, then the hold\'s alert');
  assert.deepEqual(u.notes.of('handover').map((c) => c[2].kind), ['send_failed']);
  // preSend's own never-first check: the client message is gone by the time she would send.
  const p = bh({ turns: [async () => { p.s.db.prepare('DELETE FROM wa_messages WHERE lead_id = ?').run(LEAD); return brainReply('Of course.'); }] });
  assert.deepEqual(await ask(p, 'hello'), { skipped: 'no_open_chat' });
  assert.equal(p.calls.length, 0);
  // Acknowledgements never count as a repeat for the loop guard.
  const a = bh({ turns: Array.from({ length: 5 }, () => brainReply('Sure.')) });
  for (const text of ['ok', 'تمام', 'ok', '👍', 'ok']) {
    a.tick(60_000);
    assert.equal((await ask(a, text)).answered, true, text);
  }
  assert.equal(a.lead().dana_hold_reason, null);
});

test('T12 loop guard: yes/no and greeting answers are no loop; three identical 40-char texts still are (R3-BONA-API-2, bona.u04.sec.1)', async () => {
  const y = bh({ turns: Array.from({ length: 5 }, () => brainReply('Sure.')) });
  for (const text of ['نعم', 'نعم', 'نعم', 'yes', 'السلام عليكم']) {
    y.tick(60_000);
    assert.equal((await ask(y, text)).answered, true, text);
  }
  assert.equal(y.lead().dana_hold_reason, null);
  const long = 'please send me the full price list now';
  const l = bh({ turns: [brainReply('one'), brainReply('two')] });
  await ask(l, long, { ts: T_IN - 30 * 60_000 });
  await ask(l, long, { ts: T_IN - 20 * 60_000 });
  assert.deepEqual(await ask(l, long), { skipped: 'loop' });
});

/* ======================================================================================
 * PR-B3 r2 (Claude + Codex, strict inert): legacy links and rate limits as on main; the outage,
 * the breaker and the backlog survive a restart; fixed lines re-checked in the queue.
 * ====================================================================================== */

test('LEGACY GUARD (r2, R1): links as on main — a first answer keeps its URL, later answers get up to three cards', async () => {
  assert.equal(LEGACY_MAX_LINKS, 3);
  const homes = inventory.all().slice(0, 4);
  const found = { role: 'tool_call_result', tool_call_id: 't1', content: JSON.stringify({ results: homes.map((l) => ({ id: l.id, slug: l.slug })) }) };
  const withCards = () => ({ messages: [
    { role: 'tool_call_invocation', tool_call_id: 't1', name: 'search_properties', arguments: '{}' }, found,
    { role: 'agent', content: `Here are some homes:\n- ${homes[0].title.en}` },
  ] });
  const h = bh({ auto: false, retellAnswer: withCards });
  await ask(h, 'any villas?');
  assert.equal((h.sent()[0].match(/https?:\/\//g) ?? []).length, 3, 'a first legacy message gets main\'s three cards');
  assert.equal(h.lead().needs_human, 0);
});

test('LEGACY GUARD (r2, R2): with the sender\'s day full a legacy turn hands over as main does, without paying for a Retell call', async () => {
  const h = bh({ auto: false, at: NOW });
  h.sender.dayFull = () => true;
  assert.deepEqual(await ask(h, 'hello'), { handover: 'send_failed', sent: false });
  assert.deepEqual([h.retell.chats.length, h.retell.completions.length, h.calls.length], [0, 0, 0]);
  assert.deepEqual([h.lead().needs_human, tasks(h), h.pushed.length], [1, 1, 1]);
});

test('T12 r2 links: a bubble left with no real words is dropped; with nothing left the neutral line goes, never an `empty` hand-over', async () => {
  const homes = inventory.all().slice(0, 1);
  const url = inventory.card(homes[0]).url.en;
  const found = { name: 'search_properties', result: { results: [{ id: homes[0].id, slug: homes[0].slug, url_en: url }] } };
  for (const text of [`Here it is:\n${url}`, `Villa by the sea — ${url}`, `Map: ${url}`, `And ${url}`, `Details (${url})`]) {
    const h = bh({ turns: [brainReply(text, { tools: [found] })] });
    await ask(h, 'do you have a villa?');
    assert.equal(h.sent().length, 1, text);
    assert.ok(h.sent()[0].endsWith(NEUTRAL.en), `${text} → ${h.sent()[0]}`);
    assert.deepEqual([h.lead().needs_human, tasks(h)], [0, 0], `${text}: no hand-over`);
  }
  assert.ok(FIXED_LINES.includes(NEUTRAL.en) && FIXED_LINES.includes(NEUTRAL.ar), 'the neutral line is no answer for the stats');
});

test('T12 r2 N1: a restart mid-outage sends no second line, alert, note or push, and the recovery still answers', async () => {
  const h = bh({ turns: [brainError('quota')] });
  await ask(h, 'is it free?');
  assert.equal(h.calls.length, 1);
  h.tick(60_000);
  h.client('hello??');
  const r1 = h.restart([brainError('quota')]);
  h.set(T_IN + 10 * 60_000);
  r1.dana.sweep();
  await r1.dana.flush();
  assert.equal(h.calls.length, 1, 'no second outage line after the restart');
  assert.deepEqual(r1.notes.calls, [], 'no second alert or note');
  assert.equal(h.pushed.length, 1, 'no second push');
  assert.equal(h.lead().dana_hold_until, T_IN + 20 * 60_000, 'the hold is extended');
  const r2 = h.restart([brainReply('Yes, it is free.')]);
  h.set(T_IN + 20 * 60_000);
  r2.dana.sweep();
  await r2.dana.flush();
  assert.equal(h.calls.length, 2);
  assert.equal(h.sent()[1], 'Yes, it is free.', 'the recovery answered the messages the holding line covered');
  assert.equal(r2.brain.calls[0].batchParts.length, 2, 'both waiting messages, the floor read from the database');
});

test('T12 r2 N1: with no new message, a restart still leaves the recovery turn to run when the hold expires', async () => {
  const h = bh({ turns: [brainError('down')] });
  await ask(h, 'is it free?');
  const r = h.restart([brainReply('Yes, it is.')]);
  h.set(T_IN + 10 * 60_000);
  assert.equal(r.dana.sweep().woken, 1);
  await r.dana.flush();
  assert.equal(h.sent()[1], 'Yes, it is.');
});

test('T12 r2 N2: an expired brain_out hold of a chat refused for another reason is cleared, not re-woken every minute', async () => {
  const off = bh({ turns: [brainError('quota')] });
  await ask(off, 'hello');
  off.team.setSetting('dana_enabled', '0', { by: 'system' });
  let wakes = 0;
  for (let m = 10; m < 60; m += 1) {
    off.set(T_IN + m * 60_000);
    wakes += off.dana.sweep().woken;
    await off.dana.flush();
  }
  assert.equal(wakes, 1, 'woken once, then the hold is gone');
  assert.equal(off.lead().dana_hold_reason, null);
  // A stop request during the outage: the closing line at expiry, then no more wakes.
  const st = bh({ turns: [brainError('quota'), brainError('quota')] });
  await ask(st, 'hello');
  st.tick(60_000);
  st.client('stop');
  let w = 0;
  for (let m = 10; m < 40; m += 1) {
    st.set(T_IN + m * 60_000);
    w += st.dana.sweep().woken;
    await st.dana.flush();
  }
  assert.ok(st.sent().at(-1).endsWith(CLOSING.en));
  assert.equal(st.lead().dana_off, 1);
  assert.ok(w <= 2, `${w} wakes`);
  assert.equal(st.lead().dana_hold_reason, null);
});

test('T12 r2: a queued fixed line is re-checked in the queue (a person wrote, Dana switched off) and waits for the typing floor', async () => {
  for (const meanwhile of [(h) => h.staff('I have it, thanks.', h.now() + 1), (h) => h.team.setSetting('dana_enabled', '0')]) {
    const h = bh({ turns: [brainError('quota')], pacing: { ...immediate, fifo: async (fn) => { meanwhile(h); return fn(); } } });
    await ask(h, 'hello');
    assert.equal(h.calls.length, 0, 'the queued outage line does not go');
  }
  const f = bh({ turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })], pacing: { ...immediate, typingFloorMs: () => 9000 } });
  await ask(f, 'a person please');
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.slept, [9000], 'the hand-over line waited for the typing floor');
});

test('T12 r2: the breaker counts the 30-minute window from the outbox, so a restart forgets no failure', async () => {
  const h = bh({ turns: [brainReply('a'), brainReply('b')], evo: () => ({ status: 500 }) });
  const chat = (i) => {
    const id = `LEAD-K${i}`;
    h.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: `96650000050${i}`, wa_jid: `96650000050${i}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
    h.ownerTest.setAuto(id, true);
    return id;
  };
  await ask(h, 'hi', { id: chat(1) });
  h.tick(60_000);
  await ask(h, 'hi', { id: chat(2) });
  assert.equal(h.team.getSetting('dana_enabled'), '1');
  const r = h.restart([brainReply('c')]);
  h.tick(60_000);
  const ts = h.client('hi', { id: chat(3) });
  await r.dana.answer('LEAD-K3', { ts });
  assert.equal(h.team.getSetting('dana_enabled'), '0', 'the third failure in 30 min trips it after the restart');
});

test('T12 r2: concurrent backlog turns never pass ten an hour (the 9/10 race)', async () => {
  const h = bh({ turns: Array.from({ length: 9 }, () => brainReply('Sorry for the wait.')), link: { identityOk: () => true, linkStable: () => true } });
  const add = (i) => {
    const id = `LEAD-Q${String(i).padStart(2, '0')}`;
    h.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: `9665000006${String(i).padStart(2, '0')}`, wa_jid: `9665000006${String(i).padStart(2, '0')}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
    h.ownerTest.setAuto(id, true);
    return id;
  };
  for (let i = 0; i < 9; i += 1) {
    const id = add(i);
    const ts = h.client('hi', { id, ts: h.now() - 40 * 60_000 });
    assert.equal((await h.dana.answer(id, { ts })).answered, true);
    h.tick(61_000);
  }
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const r = h.restart([async () => { await gate; return brainReply('A.'); }, async () => { await gate; return brainReply('B.'); }]);
  // A fresh process has no memory of the nine: the allowance is read from the outbox too.
  const a = add(10);
  const b = add(11);
  const ta = h.client('hi', { id: a, ts: h.now() - 40 * 60_000 });
  const tb = h.client('hi', { id: b, ts: h.now() - 40 * 60_000 });
  const both = Promise.all([r.dana.answer(a, { ts: ta }), r.dana.answer(b, { ts: tb })]);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const out = await both;
  assert.equal(out.filter((x) => x.answered).length, 1, 'the tenth goes, the eleventh waits');
  assert.ok(out.some((x) => x.skipped === 'backlog'));
});

test('T12 r2: a continuation that fails as the chat\'s second counted failure holds it AND alerts', async () => {
  const commit = fakeCommit((o) => ({ bubbles: [{ kind: 'text', text: o.text }, { kind: 'document', url: 'https://bona.azoz.uk/b/w012.pdf', fileName: 'BONA-W012.pdf', caption: 'The brochure' }] }));
  const h = bh({ commit, turns: [brainReply('Here are the details.')], evo: (n, body) => (body.mediatype === 'document' ? { status: 400 } : { status: 201, body: { key: { id: `K${n}` } } }) });
  h.client('hi', { ts: T_IN - HOUR });
  h.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 1000, status: 'failed', error: 'http_400' });
  await ask(h, 'send me the brochure');
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['send_failed', null]);
  assert.equal(h.pushed.length, 1, 'the alert');
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['send_failed']);
});

test('T12 r2: cap_day frees one turn → one waiting chat is woken (the oldest), the others wait for the next free turn', async () => {
  const pacing = createPacing({ cfg: { waLinkedAt: null }, now: () => T_IN });
  const h = bh({ pacing: { ...immediate, tier: pacing.tier }, turns: [brainReply('Now I can answer.')] });
  const at0 = T_IN - DAY + 5 * 60_000;
  for (let i = 0; i < 60; i += 1) {
    const id = `LEAD-W${String(i).padStart(3, '0')}`;
    h.s.insertLead({ lead_id: id, created: T_IN - 2 * DAY, updated: T_IN - 2 * DAY, phone_e164: `96650007${String(i).padStart(4, '0')}`, wa_jid: `96650007${String(i).padStart(4, '0')}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
    h.danaRow({ covers: at0 + i * 60_000, created: at0 + i * 60_000, id });
  }
  const waiting = [];
  for (let i = 0; i < 3; i += 1) {
    const id = `LEAD-P${i}`;
    h.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: `96650000070${i}`, wa_jid: `96650000070${i}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
    h.ownerTest.setAuto(id, true);
    const ts = h.client(`q${i}`, { id, ts: T_IN - (3 - i) * 60_000 });
    assert.equal((await h.dana.answer(id, { ts })).handover, 'cap_day');
    waiting.push(id);
  }
  h.set(at0 + DAY + 1);
  assert.equal(h.dana.sweep().woken, 1, 'one freed turn, one chat');
  await h.dana.flush();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].body.number, '966500000700', 'the oldest waiting chat first');
  assert.ok(h.s.getLead('LEAD-P1').dana_hold_until > h.now(), 'the others wait for the next free turn');
  assert.equal(h.notes.of('handover').length, 3, 'no repeat hand-over');
});

/* ======================================================================================
 * PR-B3 r3 (Claude N4, Codex P1/P2): every timed hold ends; the breaker binds test chats; a send_failed
 * hold is never replaced; ages re-checked at send time; read receipts and "composing"; documents per day.
 * ====================================================================================== */

const fillDay = (h, n, at, prefix = 'LEAD-R') => {
  for (let i = 0; i < n; i += 1) {
    const id = `${prefix}${String(i).padStart(3, '0')}`;
    h.s.insertLead({ lead_id: id, created: at - DAY, updated: at - DAY, phone_e164: `96650008${String(i).padStart(4, '0')}`, wa_jid: `96650008${String(i).padStart(4, '0')}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
    h.danaRow({ covers: at + i, created: at + i, id });
  }
};
const strictTier = () => ({ ...immediate, tier: createPacing({ cfg: { waLinkedAt: null }, now: () => T_IN }).tier });
const sweepFor = async (h, fromMs, toMs) => {
  let wakes = 0;
  for (let t = fromMs; t <= toMs; t += 60_000) {
    h.set(t);
    wakes += h.dana.sweep().woken;
    await h.dana.flush();
  }
  return wakes;
};

test('T12 r3 N4: a cap_day chat whose message passes 2 h is handed over `missed` exactly once', async () => {
  const h = bh({ pacing: strictTier(), turns: [], link: { identityOk: () => true, linkStable: () => true } });
  fillDay(h, 60, T_IN - DAY + 20 * HOUR); // the day frees its first turn only 20 h from now
  h.client('hello');
  assert.equal((await h.dana.answer(LEAD, { ts: h.now() })).handover, 'cap_day');
  await sweepFor(h, T_IN + 60_000, T_IN + 2 * HOUR + 60_000);
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['cap_day', 'missed'], 'missed at the 2-h mark, not when the day frees a turn (r4 B)');
  await sweepFor(h, T_IN + 2 * HOUR + 2 * 60_000, T_IN + 2 * HOUR + 30 * 60_000);
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['cap_day', 'missed'], 'one missed, never one a minute');
  assert.ok(h.pushed.length <= 2, `${h.pushed.length} pushes`);
  assert.equal(h.lead().dana_hold_reason, null);
});

test('T12 r3 N4: an ended cap_day hold stops waking with Dana off, and past 24 h', async () => {
  const off = bh({ pacing: strictTier(), lead: { dana_hold_reason: 'cap_day', dana_hold_until: T_IN - 60_000 } });
  off.client('hello', { ts: T_IN - 5 * 60_000 });
  off.team.setSetting('dana_enabled', '0');
  assert.ok(await sweepFor(off, T_IN, T_IN + 30 * 60_000) <= 1);
  assert.equal(off.lead().dana_hold_reason, null);
  const old = bh({ pacing: strictTier(), lead: { dana_hold_reason: 'cap_day', dana_hold_until: T_IN - 60_000 } });
  old.client('hello', { ts: T_IN - DAY - HOUR });
  assert.ok(await sweepFor(old, T_IN, T_IN + 30 * 60_000) <= 1);
  assert.equal(old.lead().dana_hold_reason, null);
});

test('T12 r3: the breaker (dana_enabled 0 by system) binds a per-chat test too; the owner\'s own switch-off does not', async () => {
  const h = bh({ lead: { dana_test: 1 } });
  h.team.setSetting('dana_enabled', '0', { by: 'system' });
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'off' });
  h.team.setSetting('dana_enabled', '0', { by: 'USR-owner' });
  assert.equal(h.dana.eligible(LEAD).ok, true, "the owner's test flag on this chat, as on main");
  // A fixed line queued when the breaker trips does not go, test chat or not.
  const q = bh({ lead: { dana_test: 1 }, turns: [brainError('quota')], pacing: { ...immediate, fifo: async (fn) => { q.team.setSetting('dana_enabled', '0', { by: 'system' }); return fn(); } } });
  await ask(q, 'hello');
  assert.equal(q.sent().length, 0);
});

test('identity alert: none while Stop everything or the breaker halts the assistant, even for a test chat; as before once it runs', async () => {
  const mk = () => bh({ lead: { dana_test: 1 }, wa: { ownNumberFrom: 'instance' }, link: { identityOk: () => false, identityMismatch: () => true, linkStable: () => true } });
  // Stop everything: a test chat is still refused, but nothing is raised to the owners.
  const s = mk();
  s.team.stopAll({ by: s.team.getUserByPhone('966500000009').user_id });
  assert.deepEqual(await s.dana.answer(LEAD, { ts: s.now() }), { skipped: 'identity' });
  assert.deepEqual(s.owners, []);
  // The send-failure breaker ('system' off) is a halt too.
  const b = mk();
  b.team.setSetting('dana_enabled', '0', { by: 'system' });
  assert.deepEqual(await b.dana.answer(LEAD, { ts: b.now() }), { skipped: 'identity' });
  assert.deepEqual(b.owners, []);
  // Not halted (a test chat on): the alert is raised as before.
  const ok = mk();
  assert.deepEqual(await ok.dana.answer(LEAD, { ts: ok.now() }), { skipped: 'identity' });
  assert.deepEqual(ok.owners, [{ reason: 'identity_mismatch' }]);
});

test('Stop everything (dana_enabled 0 by stop-all:<user>) binds a per-chat test too, until a person turns the assistant on; the owner\'s own off and the breaker are as before', async () => {
  const h = bh({ lead: { dana_test: 1 }, turns: [brainReply('Yes, it is free.')] });
  const owner = h.team.getUserByPhone('966500000009');
  // (1) Stop everything: the test chat gets no AI reply. It is no breaker: no 'system' write, no alert, /health says none.
  assert.ok(h.team.stopAll({ by: owner.user_id }).includes('dana_enabled'));
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'off' });
  await ask(h, 'is the villa free?');
  assert.equal(h.sent().length, 0);
  assert.equal(h.dana.health().breaker, false);
  assert.equal(h.team.changedBy('dana_enabled').by, 'stop-all');
  assert.deepEqual([h.notes.of('alert').length, h.owners.length], [0, 0]);
  assert.equal(h.lead().dana_test, 1, 'the test flag is kept');
  // (2) The owner turns the assistant on: the same chat is answered again.
  h.team.setSetting('dana_enabled', '1', { by: owner.user_id });
  assert.equal(h.dana.eligible(LEAD).ok, true);
  await ask(h, 'is the villa free?');
  assert.equal(h.sent().length, 1);
  assert.match(h.sent()[0], /Yes, it is free\./);
  // (3) The owner's own switch-off still lets the test chat through, as before.
  h.team.setSetting('dana_enabled', '0', { by: owner.user_id });
  assert.equal(h.dana.eligible(LEAD).ok, true);
  // Stop everything pressed while the owner has it off: its mark goes on, and the test chat is held too.
  assert.ok(h.team.stopAll({ by: owner.user_id }).includes('dana_enabled'));
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'off' });
  assert.deepEqual(h.team.stopAll({ by: owner.user_id }), [], 'a second press changes nothing');
  // (4) The breaker is unchanged: 'system' blocks the test chat, /health says so, and Stop everything leaves its mark.
  const b = bh({ lead: { dana_test: 1 } });
  b.team.setSetting('dana_enabled', '0', { by: 'system' });
  assert.deepEqual(b.dana.eligible(LEAD), { ok: false, reason: 'off' });
  assert.equal(b.dana.health().breaker, true);
  assert.ok(!b.team.stopAll({ by: b.team.getUserByPhone('966500000009').user_id }).includes('dana_enabled'));
  assert.equal(b.team.changedBy('dana_enabled').by, 'system');
  assert.equal(b.dana.health().breaker, true);
});

test('T12 r3: a send_failed hold (until a person) is never replaced by an outage\'s timed hold', async () => {
  const h = bh({ turns: [brainError('quota')], evo: () => ({ status: 400 }) });
  h.client('hi', { ts: T_IN - HOUR });
  h.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 1000, status: 'failed', error: 'http_400' });
  await ask(h, 'is it free?');
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['send_failed', null]);
});

test('T12 r3: the message\'s age is checked again at send time — 29m59s becomes backlog, 1h59m becomes missed', async () => {
  const b = bh({ turns: [async () => { b.tick(2000); return brainReply('Sorry for the wait.'); }], link: { identityOk: () => true, linkStable: () => false } });
  b.client('hello', { ts: T_IN - 30 * 60_000 + 1000 });
  assert.deepEqual(await b.dana.answer(LEAD, { ts: T_IN - 30 * 60_000 + 1000 }), { skipped: 'backlog' });
  assert.equal(b.sent().length, 0, 'over 30 min by send time: the backlog rule, and the link has not held');
  const m = bh({ turns: [async () => { m.tick(2 * 60_000); return brainReply('Sorry for the wait.'); }], link: { identityOk: () => true, linkStable: () => true } });
  m.client('hello', { ts: T_IN - 2 * HOUR + 60_000 });
  const r = await m.dana.answer(LEAD, { ts: T_IN - 2 * HOUR + 60_000 });
  assert.equal(r.handover, 'missed');
  assert.equal(m.sent().length, 0, 'over 2 h by send time: never answered');
});

test('T12 r3: an outage recovery under a full day cap is handed over and held, not woken every minute', async () => {
  const h = bh({ pacing: strictTier(), turns: [brainError('quota')] });
  await ask(h, 'is it free?');
  assert.equal(h.sent().length, 1);
  fillDay(h, 60, T_IN - DAY + 3 * HOUR);
  const wakes = await sweepFor(h, T_IN + 10 * 60_000, T_IN + 40 * 60_000);
  assert.equal(wakes, 1, 'woken once: the cap_day hand-over holds it until the day frees a turn');
  assert.equal(h.lead().dana_hold_reason, 'cap_day');
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['brain', 'cap_day']);
});

test('T12 r3: a brain turn marks the batch read and shows "composing" (T00 shapes); a failure there blocks nothing and counts for nothing; legacy has neither', async () => {
  const h = bh({ turns: [brainReply('Of course.')], pacing: { ...immediate, typingFloorMs: () => 9000 },
    evo: (n, body) => (body.readMessages || body.presence ? { status: 500 } : { status: 201, body: { key: { id: `K${n}` } } }) });
  const ts = h.client('hello');
  await h.dana.answer(LEAD, { ts });
  assert.equal(h.sent().length, 1, 'the answer went');
  for (const l of h.laters) await l.fn();
  const read = h.calls.find((c) => c.url.includes('/chat/markMessageAsRead/'));
  const typing = h.calls.find((c) => c.url.includes('/chat/sendPresence/'));
  assert.deepEqual(read.body, { readMessages: [{ id: 'C1', fromMe: false, remoteJid: CLIENT_JID }] });
  assert.deepEqual(typing.body, { number: CLIENT, presence: 'composing', delay: 9000 });
  assert.ok(h.laters.find((l) => l.ms >= 1000 && l.ms <= 3000), 'the read receipt 1-3 s after the batch fired');
  assert.equal(h.s.db.prepare("SELECT COUNT(*) n FROM wa_outbox WHERE status <> 'accepted'").get().n, 0, 'no outbox row for either');
  assert.deepEqual([h.lead().dana_hold_reason, h.team.getSetting('dana_enabled')], [null, '1']);
  // An @lid chat: the receipt names the phone jid (T00 finding 4: Evolution drops @lid keys).
  const lid = bh({ turns: [brainReply('Of course.')], lead: { wa_jid: '123456789012345@lid', wa_lid: '123456789012345@lid' } });
  await ask(lid, 'hello');
  for (const l of lid.laters) await l.fn();
  assert.equal(lid.calls.find((c) => c.url.includes('/chat/markMessageAsRead/')).body.readMessages[0].remoteJid, CLIENT_JID);
  assert.equal(lid.calls.some((c) => c.url.includes('/chat/sendPresence/')), false, 'no floor left: no "composing"');
  const legacy = bh({ auto: false, pacing: { ...immediate, typingFloorMs: () => 9000 } });
  await ask(legacy, 'hello');
  assert.deepEqual(legacy.laters, []);
  assert.equal(legacy.calls.some((c) => c.url.includes('/chat/')), false);
});

test('T12 r3: a queued fixed line re-checks the own-number rule and the instance identity', async () => {
  const own = bh({ lead: { inbox_via: 'own_number' }, turns: [brainError('quota')], pacing: { ...immediate, fifo: async (fn) => { own.ownerTest.ownNumberOk = () => false; return fn(); } } });
  await ask(own, 'hello');
  assert.equal(own.sent().length, 0, 'the rule went off in the queue');
  let ok = true;
  const id = bh({ turns: [brainError('quota')], wa: { ownNumberFrom: 'instance' }, link: { identityOk: () => ok, linkStable: () => true },
    pacing: { ...immediate, fifo: async (fn) => { ok = false; return fn(); } } });
  await ask(id, 'hello');
  assert.equal(id.sent().length, 0, 'the identity failed in the queue');
});

test('T12 r3: one brochure document per chat per day (the tier); a second becomes its link', async () => {
  const doc = { kind: 'document', url: 'https://bona.azoz.uk/b/w012.pdf', fileName: 'BONA-W012.pdf', caption: 'BONA-W012 brochure' };
  const commit = fakeCommit((o) => ({ bubbles: [{ kind: 'text', text: o.text }, doc] }));
  const h = bh({ commit, turns: [brainReply('Here it is.'), brainReply('And again.')] });
  await ask(h, 'brochure please');
  h.tick(60_000);
  await ask(h, 'send it again please');
  const media = h.calls.filter((c) => c.url.includes('/sendMedia/'));
  assert.equal(media.length, 1, 'one document a day');
  assert.ok(h.sent().some((t) => t.includes('BONA-W012 brochure') && t.includes(doc.url)), 'the second as its link');
});

test('bot brochure rule: the ledger row (origin bot) is written only after WhatsApp took the document, or may have; a failed one writes none', async () => {
  const doc = { kind: 'document', url: 'https://bona.azoz.uk/b/w012.pdf', fileName: 'BONA-W012-brochure.pdf', caption: 'BONA-W012 brochure', mediaKind: 'document', listingId: 'BONA-W012' };
  const commit = () => fakeCommit((o) => ({ bubbles: [{ kind: 'text', text: o.text }, doc] }));
  const withLedger = async (evo) => {
    let ledgerRef = null;
    const lazy = { record: (o) => ledgerRef.record(o), alreadySent: (...a) => ledgerRef.alreadySent(...a) };
    const h = bh({ commit: commit(), turns: [brainReply('Here it is.')], evo, ledger: lazy });
    ledgerRef = createLedger({ db: h.s, now: () => h.now() });
    await ask(h, 'send me the brochure');
    const before = ledgerRef.listForLead(LEAD).length;
    for (const l of h.laters) await l.fn(); // the row is written after the answer was handed on (R1 B5 c)
    return { h, before, rows: ledgerRef.listForLead(LEAD) };
  };
  const ok = await withLedger(null);
  assert.equal(ok.before, 0, 'R1 B5 c: nothing is written on the answer\'s way');
  assert.equal(ok.h.calls.filter((c) => c.url.includes('/sendMedia/')).length, 1);
  assert.deepEqual(ok.rows.map((r) => [r.listing_id, r.mode, r.origin, r.status]), [['BONA-W012', 'pdf', 'bot', 'accepted']]);
  const unsure = await withLedger((n, body) => (body.mediatype === 'document' ? { status: 500 } : { status: 201, body: { key: { id: `K${n}` } } }));
  assert.deepEqual(unsure.rows.map((r) => [r.listing_id, r.status]), [['BONA-W012', 'uncertain']], 'a send that may have gone counts as sent');
  const failed = await withLedger((n, body) => (body.mediatype === 'document' ? { status: 400 } : { status: 201, body: { key: { id: `K${n}` } } }));
  assert.deepEqual(failed.rows, [], 'a refused document leaves no ledger row');
  // A ledger that throws never stops the answer.
  const broken = bh({ commit: commit(), turns: [brainReply('Here it is.')], ledger: { record() { throw new Error('disk full'); } } });
  assert.equal((await ask(broken, 'send me the brochure')).answered, true);
  for (const l of broken.laters) await l.fn();
  assert.ok(broken.logs.some((l) => l.evt === 'dana.ledger_failed'), 'a failing database is a logged miss');
  // R1 B5 b: a chat that is no longer an open inbox chat when the row would be written gets no row.
  let ref2 = null;
  const gone = bh({ commit: commit(), turns: [brainReply('Here it is.')], ledger: { record: (o) => ref2.record(o), alreadySent: () => null } });
  ref2 = createLedger({ db: gone.s, now: () => gone.now() });
  await ask(gone, 'send me the brochure');
  gone.s.db.prepare("UPDATE leads SET inbox_state = 'out' WHERE lead_id = ?").run(LEAD);
  for (const l of gone.laters) await l.fn();
  assert.deepEqual(ref2.listForLead(LEAD), [], 'no row for a chat that left the inbox');
  assert.ok(gone.logs.some((l) => l.evt === 'dana.ledger_skipped' && l.code === 'chat_gone'));
  // No ledger wired (today's wiring): nothing changes.
  const none = bh({ commit: commit(), turns: [brainReply('Here it is.')] });
  assert.equal((await ask(none, 'send me the brochure')).answered, true);
});

test('bot brochure rule end to end: switch OFF is main\'s answer call for call; ON sends the PDF only when THIS batch asked', async () => {
  const pdf = { name: 'send_brochure', args: { listing_id: 'BONA-W003' }, result: { will_send: 'pdf', reason: 'ok' } };
  const play = async ({ wired, on, texts, replies = [brainReply('Sending it now.', { tools: [pdf] })] }) => {
    const rule = createBrochureRule({ isOn: (k) => hRef.team.isOn(k) });
    let hRef = null;
    const commit = danaCommitModule.createDanaCommit({ inventory, siteUrl: SITE, ...(wired ? { asked: (l, t, b) => rule.askedUnlessOff(l, t, b) } : {}) });
    const h = bh({ commit, turns: replies });
    hRef = h;
    if (on) h.team.setSetting('bot_brochure_ask', '1');
    h.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 1000 }); // introduced already
    const rs = [];
    for (const text of texts) { rs.push(await ask(h, text)); h.tick(60_000); }
    return { h, r: rs.at(-1), media: h.calls.filter((c) => c.url.includes('/sendMedia/')).length, bodies: h.calls.map((c) => c.body) };
  };
  const main = await play({ wired: false, on: false, texts: ['what is the price?'] });
  const off = await play({ wired: true, on: false, texts: ['what is the price?'] });
  assert.equal(main.media, 1, 'today: the model asked for a PDF, so one goes');
  assert.deepEqual(off.bodies, main.bodies, 'OFF: the same calls, the same bodies');
  assert.deepEqual(off.r, main.r, 'OFF: the same answer');
  const noAsk = await play({ wired: true, on: true, texts: ['what is the price?'] });
  assert.equal(noAsk.media, 0, 'ON, no ask: no PDF');
  assert.equal(noAsk.r.answered, true, 'the text reply still goes');
  const asked = await play({ wired: true, on: true, texts: ['ابي البروشور لو سمحت'] });
  assert.equal(asked.media, 1, 'ON, asked: one PDF');
  // R1 B3: an ask in an EARLIER batch that was answered with text only does not allow a PDF in a later, unrelated turn.
  const later = await play({ wired: true, on: true, texts: ['send me the brochure', 'what is the price?'], replies: [brainReply('Here is the info.'), brainReply('Sending it now.', { tools: [pdf] })] });
  assert.equal(later.media, 0, 'the old ask was answered; the later turn asked for nothing');
});

test('R1 B3: the run registers its own batch for the brochure rule while the model runs, and clears it after', async () => {
  const events = [];
  const spy = { setBatch: (id, b) => events.push(['set', id, b.map((m) => m.text)]), clearBatch: (id) => events.push(['clear', id]) };
  const h = bh({ turns: [brainReply('Hello')], brochureBatch: spy });
  h.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 1000 });
  await ask(h, 'send me the brochure');
  assert.deepEqual(events, [['set', LEAD, ['send me the brochure']], ['clear', LEAD]]);
});

test('T12 r3: during an outage the batch reaches back no further than 24 h', async () => {
  const h = bh({ turns: [brainError('quota'), brainReply('Yes.')] });
  h.client('a day ago', { ts: T_IN - DAY - 60_000 });
  await ask(h, 'is it free?');
  h.set(T_IN + 10 * 60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.deepEqual(h.brain.calls[1].batchParts, ['is it free?']);
});

/* ======================================================================================
 * PR-B3 r4 (Codex P1s): one waiting-message source, one deadline per hold, one send gate, the breaker
 * under an owner-off switch, and the documents and links of a turn counted where they go.
 * ====================================================================================== */

test('T12 r4 A: an outage-covered message survives a cap that replaces brain_out with cap_day, and is answered when the day frees a turn', async () => {
  const h = bh({ pacing: strictTier(), turns: [brainError('quota'), brainReply('Yes, it is still free.')] });
  await ask(h, 'is it free?');
  // 59 turns of other chats plus the holding line fill the day; the oldest ages out at 20 min (the message still fresh).
  const base = T_IN + 20 * 60_000 - DAY;
  fillDay(h, 59, base);
  h.set(T_IN + 10 * 60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.lead().dana_hold_reason, 'cap_day');
  h.set(base + DAY + 1);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.sent().at(-1), 'Yes, it is still free.', 'the question the holding line covered was never lost');
});

test('T12 r4 A: a recovery deferred as backlog keeps its hold and its message until the reply is accepted', async () => {
  let stable = false;
  const h = bh({ turns: [brainError('down'), async () => { h.tick(2 * 60_000); return brainReply('one'); }, brainReply('Here is your answer.')], link: { identityOk: () => true, linkStable: () => stable } });
  await ask(h, 'is it free?');
  h.set(T_IN + 29 * 60_000); // the brain is back at 29 min; the reply reaches the queue past 30 min, the link unstable
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.sent().length, 1, 'deferred: only the holding line so far');
  assert.equal(h.lead().dana_hold_reason, 'brain_out', 'the hold stays until a reply is accepted');
  stable = true;
  h.tick(60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.sent().length, 2, 'answered once the link held');
  assert.equal(h.lead().dana_hold_reason, null);
});

test('T12 r4 B: under a day-long timed hold, `missed` is recorded at the 2-h mark', async () => {
  const h = bh({ turns: [] });
  h.client('hello', { ts: T_IN });
  h.s.updateLead(LEAD, { dana_hold_reason: 'cap_chat', dana_hold_until: T_IN + DAY });
  await sweepFor(h, T_IN + 60_000, T_IN + 2 * HOUR - 60_000);
  assert.equal(h.notes.of('handover').length, 0, 'before 2 h nothing');
  await sweepFor(h, T_IN + 2 * HOUR, T_IN + 2 * HOUR + 60_000);
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed']);
  assert.equal(h.lead().dana_hold_reason, null);
});

test('T12 r4 C: a fixed line that reaches the queue after 2 h is `missed` with no client line', async () => {
  const h = bh({ turns: [async () => { h.tick(15_000); return brainError('quota'); }], link: { identityOk: () => true, linkStable: () => true } });
  h.client('hello', { ts: T_IN - 2 * HOUR + 10_000 });
  await h.dana.answer(LEAD, { ts: T_IN - 2 * HOUR + 10_000 });
  assert.equal(h.sent().length, 0, 'no outage line after the 2-h cutoff');
  assert.ok(h.notes.of('handover').some((c) => c[2].kind === 'missed'));
  assert.equal(h.lead().dana_hold_reason, null);
});

test('T12 r4 C: overlapping turns never pass the global document cap; a document over it goes as its link', async () => {
  const doc = (n) => ({ kind: 'document', url: `https://bona.azoz.uk/b/w0${n}.pdf`, fileName: `BONA-W0${n}.pdf`, caption: `BONA-W0${n} brochure` });
  let chain = Promise.resolve();
  const serial = (fn) => { const run = chain.then(fn); chain = run.then(() => {}, () => {}); return run; };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const n = { v: 10 };
  const commit = fakeCommit((o) => ({ bubbles: [{ kind: 'text', text: o.text }, doc(n.v += 1)] }));
  const h = bh({ commit, pacing: { ...strictTier(), fifo: serial }, turns: [async () => { await gate; return brainReply('A.'); }, async () => { await gate; return brainReply('B.'); }] });
  for (let i = 0; i < 14; i += 1) h.danaRow({ covers: T_IN - HOUR + i, created: T_IN - HOUR + i, id: LEAD, media: 'document' });
  h.s.insertLead({ lead_id: 'LEAD-D2', created: T_IN - DAY, updated: T_IN - DAY, phone_e164: '966500000902', wa_jid: '966500000902@s.whatsapp.net', channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
  h.s.insertLead({ lead_id: 'LEAD-D3', created: T_IN - DAY, updated: T_IN - DAY, phone_e164: '966500000903', wa_jid: '966500000903@s.whatsapp.net', channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
  for (const id of ['LEAD-D2', 'LEAD-D3']) {
    h.ownerTest.setAuto(id, true);
    h.client('hi', { id, ts: T_IN - HOUR });
    h.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 500, id });
  }
  const a = h.client('brochure please', { id: 'LEAD-D2' });
  const b = h.client('brochure please', { id: 'LEAD-D3' });
  const both = Promise.all([h.dana.answer('LEAD-D2', { ts: a }), h.dana.answer('LEAD-D3', { ts: b })]);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  await both;
  assert.equal(h.calls.filter((c) => c.url.includes('/sendMedia/')).length, 1, 'the 15th goes as a document, the 16th does not');
  assert.ok(h.sent().some((t) => /BONA-W0\d+ brochure — https:\/\/bona\.azoz\.uk\/b\//.test(t)), 'the other as its link');
});

test('T12 r4 D: three real Evolution failures across test chats trip the breaker though the global switch is owner-off; test chats are then blocked', async () => {
  const h = bh({ enabled: false, turns: Array.from({ length: 4 }, () => brainReply('hello')), evo: () => ({ status: 500 }) });
  h.team.setSetting('dana_enabled', '0', { by: 'USR-owner' });
  const chat = (i) => {
    const id = `LEAD-T${i}`;
    h.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: `96650000091${i}`, wa_jid: `96650000091${i}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in', dana_test: 1 });
    h.ownerTest.setAuto(id, true);
    return id;
  };
  for (let i = 1; i <= 3; i += 1) {
    await ask(h, 'hi', { id: chat(i) });
    h.tick(60_000);
  }
  assert.equal(h.dana.health().breaker, true, 'tripped by the failures themselves');
  assert.deepEqual(h.owners, [{ reason: 'dana_paused' }]);
  const id = chat(4);
  h.client('hi', { id });
  assert.deepEqual(h.dana.eligible(id), { ok: false, reason: 'off' }, 'a test chat is blocked once it tripped');
});

test('T12 r4 E: a brochure turned into its link obeys the link limit, and the logged link count is taken after it', async () => {
  const homes = inventory.all().slice(0, 2);
  const urls = homes.map((l) => inventory.card(l).url.en);
  const found = { name: 'search_properties', result: { results: homes.map((l, i) => ({ id: l.id, slug: l.slug, url_en: urls[i] })) } };
  const doc = { kind: 'document', url: 'https://bona.azoz.uk/b/w012.pdf', fileName: 'BONA-W012.pdf', caption: 'BONA-W012 brochure' };
  const commit = fakeCommit((o) => ({ bubbles: [{ kind: 'text', text: o.text }, doc] }));
  const h = bh({ commit, turns: [brainReply(`Two homes:\n${urls[0]}\n${urls[1]}`, { tools: [found] })] });
  h.client('hi', { ts: T_IN - HOUR });
  h.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 500 }); // introduced
  h.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 600, media: 'document' }); // today's one document
  await ask(h, 'and the brochure?');
  assert.equal(h.calls.filter((c) => c.url.includes('/sendMedia/')).length, 0);
  assert.equal(h.sent().join('\n').match(/https:\/\//g).length, 2, 'MAX_LINKS: the brochure link has no room left');
  assert.equal(h.logs.find((l) => l.evt === 'dana.answered').links, 2);
});

test('T12 r4 E: one sweep runs a chat once — a cap_day chat also in the backlog map gives exactly one `missed`', async () => {
  const h = bh({ pacing: strictTier(), turns: [brainReply('x')], link: { identityOk: () => true, linkStable: () => false } });
  h.client('hello', { ts: T_IN - 45 * 60_000 });
  assert.deepEqual(await h.dana.answer(LEAD, { ts: T_IN - 45 * 60_000 }), { skipped: 'backlog' });
  h.s.updateLead(LEAD, { dana_hold_reason: 'cap_day', dana_hold_until: T_IN + DAY });
  await sweepFor(h, T_IN + HOUR + 15 * 60_000, T_IN + HOUR + 20 * 60_000);
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed']);
});

/* ======================================================================================
 * PR-B3 r5 (Claude N5/N6, Codex P1/P2): only the outage line is a non-answer; a recovery that hands over
 * ends the outage hold; fixed lines take the backlog gate and the caps; missed and uncertain escalate.
 * ====================================================================================== */

const timeoutErr = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

test('T12 r5 N6 P-a: "Let the AI answer again" after a stop-word false positive answers the new message; the stop never fires again', async () => {
  const h = bh({ turns: [brainReply('Yes, there is a bus stop two minutes from the villa.')] });
  await ask(h, 'do not contact the neighbours yet');
  assert.ok(h.sent()[0].endsWith(CLOSING.en));
  h.tick(60_000);
  assert.deepEqual(await ask(h, 'no, I meant is there a bus stop near the villa'), { skipped: 'chat_off' });
  h.tick(30_000);
  answerAgain(h); // the dashboard button: the lead row and its audit row (r16: the stop scope starts at it)
  h.tick(60_000);
  await ask(h, 'so?');
  assert.equal(h.sent().filter((t) => t.endsWith(CLOSING.en)).length, 1, 'no second closing line');
  assert.equal(h.sent().at(-1), 'Yes, there is a bus stop two minutes from the villa.');
  assert.equal(h.lead().dana_off, 0);
  // r16 G2 (Claude N10): what was sent before the button is the person's judged past, history only, never the batch.
  assert.deepEqual(h.brain.calls[0].batchParts, ['so?']);
  // The r16 follow-up: nor as history (a client row before the button; staff and assistant rows would stay).
  assert.ok(!h.brain.calls[0].history.some((x) => /bus stop near the villa|neighbours/.test(x.content)), 'no pre-button client row');
});

test('T12 r5 N6 P-b: after an auto hand-over the handed-over request is not shown again as unanswered', async () => {
  const h = bh({ turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'offer' } }] }), brainReply('Yes, two covered spaces.')] });
  await ask(h, 'I want to make an offer on the villa');
  assert.ok(h.sent()[0].endsWith(HANDOVER.en));
  h.tick(60_000);
  await ask(h, 'also, is there parking?');
  assert.deepEqual(h.brain.calls[1].batchParts, ['also, is there parking?']);
});

test('T12 r5 N6: a cap between two failed retries of one outage sends no second holding line (read from the outbox, not the hold type)', async () => {
  const h = bh({ pacing: strictTier(), turns: [brainError('quota'), brainError('quota')] });
  await ask(h, 'is it free?');
  assert.equal(h.sent().length, 1);
  const base = T_IN + 12 * 60_000 - DAY;
  fillDay(h, 59, base);
  h.set(T_IN + 10 * 60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.lead().dana_hold_reason, 'cap_day', 'the cap replaced the outage hold');
  h.set(base + DAY + 1);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.brain.calls.length, 2, 'the brain was tried again');
  assert.equal(h.sent().length, 1, 'still one holding line for the outage');
});

test('T12 r5 N5 P-c: a recovery that ends in a hand-over (refusal, guard, request_human with no text) ends the outage hold: 1 brain call, no loop', async () => {
  for (const second of [brainError('refusal'), brainError('guard'), brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })]) {
    const h = bh({ lead: { needs_human: 1 }, turns: [brainError('quota'), second, brainReply('never')] });
    await ask(h, 'hello');
    await sweepFor(h, T_IN + 10 * 60_000, T_IN + 70 * 60_000);
    assert.equal(h.brain.calls.length, 2, 'the outage call and one recovery call');
    assert.equal(h.lead().dana_hold_reason, null);
  }
});

test('T12 r5: a queued fixed line takes the backlog gate and the caps at send time', async () => {
  // The message turns 30 min old while the hand-over line waits, and the link has not held: the line waits too.
  const b = bh({ link: { identityOk: () => true, linkStable: () => false },
    turns: [async () => { b.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }] });
  b.client('a person please', { ts: T_IN - 30 * 60_000 + 1000 });
  await b.dana.answer(LEAD, { ts: T_IN - 30 * 60_000 + 1000 });
  assert.equal(b.sent().length, 0, 'backlog at send time: the line does not go');
  // The strict day at 59: another chat takes the 60th turn while the outage line waits, so the line does not make a 61st.
  const pacing = strictTier();
  const c = bh({ turns: [brainError('quota')], pacing: { ...pacing, fifo: async (fn) => { c.danaRow({ covers: T_IN - 1, created: T_IN - 1, id: 'LEAD-R058' }); return fn(); } } });
  fillDay(c, 59, T_IN - HOUR); // 59 turns: the run passes; the race row in the queue makes 60
  await ask(c, 'hello');
  assert.equal(c.sent().length, 0, 'the cap holds at send time');
  assert.equal(c.inbox.countDanaTurns({ sinceTs: T_IN - DAY }), 60, 'never 61');
});

test('T12 r5: a hand-over whose message passes 2 h before its line goes is recorded as missed (a refusal at 1h59m50s)', async () => {
  const h = bh({ turns: [async () => { h.tick(15_000); return brainError('refusal'); }], link: { identityOk: () => true, linkStable: () => true } });
  h.client('hello', { ts: T_IN - 2 * HOUR + 10_000 });
  const r = await h.dana.answer(LEAD, { ts: T_IN - 2 * HOUR + 10_000 });
  assert.equal(r.handover, 'missed');
  assert.equal(h.sent().length, 0);
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed'], 'no lingering brain_refusal');
  assert.equal(h.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff'").get(LEAD).reason, 'missed');
});

test('T12 r5: an uncertain recovery send is not counted as recovered: the hold ends, a send_failed hand-over (flag + note, no line), no resend', async () => {
  let n = 0;
  const h = bh({ turns: [brainError('quota'), brainReply('Back now.'), brainReply('never')], evo: (k, body) => ((n += 1) === 2 ? { throws: timeoutErr() } : { status: 201, body: { key: { id: `K${k}` } } }) });
  await ask(h, 'is it free?');
  h.set(T_IN + 10 * 60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.lead().dana_hold_reason, null);
  assert.equal(h.lead().needs_human, 1);
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['brain', 'send_failed']);
  const lines = h.calls.filter((c) => c.url.includes('/message/')).length;
  await sweepFor(h, T_IN + 11 * 60_000, T_IN + 40 * 60_000);
  assert.equal(h.calls.filter((c) => c.url.includes('/message/')).length, lines, 'never sent again');
  assert.equal(h.brain.calls.length, 2);
});

/* ======================================================================================
 * PR-B3 r6 (Codex P1s): an open outage is one whose marked line is newer than her last accepted brain answer;
 * a person-wait hold survives an unsure recovery; fixed lines spend the backlog allowance; an owed line is
 * sent by the sweep itself; the queue's missed fixes the task; a restart mid-line keeps the mark.
 * ====================================================================================== */

test('T12 r6 1: an unsure recovery never clears a send_failed hold afterFailure just set', async () => {
  let n = 0;
  const h = bh({ turns: [brainError('quota'), brainReply('Back now.')], evo: (k) => ((n += 1) === 2 ? { throws: timeoutErr() } : { status: 201, body: { key: { id: `K${k}` } } }) });
  h.client('hi', { ts: T_IN - HOUR });
  h.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 1000, status: 'failed', error: 'http_400' }); // one counted failure today
  await ask(h, 'is it free?');
  h.set(T_IN + 10 * 60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['send_failed', null], 'the second counted failure: held until a person writes');
});

test('T12 r6 1: an unsure recovery is still a recovery when cap_day replaced brain_out meanwhile (read from the outage mark)', async () => {
  let n = 0;
  const h = bh({ pacing: strictTier(), turns: [brainError('quota'), brainReply('Back now.')], evo: (k) => ((n += 1) === 2 ? { throws: timeoutErr() } : { status: 201, body: { key: { id: `K${k}` } } }) });
  await ask(h, 'is it free?');
  const base = T_IN + 20 * 60_000 - DAY;
  fillDay(h, 59, base);
  h.set(T_IN + 10 * 60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.lead().dana_hold_reason, 'cap_day');
  h.set(base + DAY + 1);
  h.dana.sweep();
  await h.dana.flush();
  assert.ok(h.notes.of('handover').some((c) => c[2].kind === 'send_failed'), 'the recovery hand-over, though the hold was cap_day');
});

test('T12 r6 2: a recovery reply closes the outage; a later outage gets its own line and alert', async () => {
  const h = bh({ turns: [brainError('quota'), brainReply('Yes, it is free.'), brainError('quota')] });
  await ask(h, 'is it free?');
  h.set(T_IN + 10 * 60_000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.sent()[1], 'Yes, it is free.');
  h.tick(5 * 60_000);
  await ask(h, 'and the price?');
  assert.equal(h.sent().length, 3, 'a second holding line for the second outage');
  assert.ok(h.sent()[2].endsWith(HANDOVER.en));
  assert.equal(h.notes.of('alert').filter((c) => c[1] === 'brain_out').length, 2);
});

test('T12 r6 3: a fixed line sent as a backlog answer spends the ten-an-hour allowance', async () => {
  const h = bh({ link: { identityOk: () => true, linkStable: () => true },
    turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }), brainReply('never')] });
  for (let i = 0; i < 9; i += 1) {
    const id = `LEAD-H${i}`;
    h.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: `96650000110${i}`, wa_jid: `96650000110${i}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
    h.danaRow({ covers: T_IN - 50 * 60_000, created: T_IN - 10 * 60_000, id, guarded: 1 });
  }
  h.client('a person please', { ts: T_IN - 40 * 60_000 });
  await h.dana.answer(LEAD, { ts: T_IN - 40 * 60_000 });
  assert.equal(h.sent().length, 1, 'the hand-over line went as the tenth backlog answer');
  const id = 'LEAD-H9';
  h.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: '966500001109', wa_jid: '966500001109@s.whatsapp.net', channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
  h.ownerTest.setAuto(id, true);
  const ts = h.client('hello?', { id, ts: T_IN - 40 * 60_000 });
  assert.deepEqual(await h.dana.answer(id, { ts }), { skipped: 'backlog' }, 'the allowance is used up');
});

test('T12 r6 4: a deferred closing line is owed and the sweep sends it itself (a privacy stop, then the link holds)', async () => {
  let stable = false;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable },
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'privacy' } }] }); }] });
  h.client('what do you do with what I sent you', { ts: T_IN - 30 * 60_000 + 1000 });
  await h.dana.answer(LEAD, { ts: T_IN - 30 * 60_000 + 1000 });
  assert.equal(h.lead().dana_off, 1);
  assert.equal(h.sent().length, 0, 'the closing line waits: backlog, the link not held');
  assert.equal(h.lead().dana_hold_reason, 'owed_closing');
  stable = true;
  await sweepFor(h, h.now() + 60_000, h.now() + 3 * 60_000);
  assert.equal(h.sent().length, 1);
  assert.ok(h.sent()[0].endsWith(CLOSING.en), 'the owed closing line, despite dana_off');
  assert.equal(h.brain.calls.length, 1, 'no second model turn');
  assert.equal(h.lead().dana_hold_reason, null);
});

test('T12 r6 4: a deferred hand-over line is owed and sent by the sweep, not re-asked of the model', async () => {
  let stable = false;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable },
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }, brainReply('never')] });
  h.client('a person please', { ts: T_IN - 30 * 60_000 + 1000 });
  await h.dana.answer(LEAD, { ts: T_IN - 30 * 60_000 + 1000 });
  assert.equal(h.lead().dana_hold_reason, 'owed_handover');
  stable = true;
  await sweepFor(h, h.now() + 60_000, h.now() + 3 * 60_000);
  assert.equal(h.sent().length, 1);
  assert.ok(h.sent()[0].endsWith(HANDOVER.en));
  assert.equal(h.brain.calls.length, 1);
});

test('T12 r6 5: when the queue crosses 2 h, the hand-off task becomes missed too', async () => {
  const h = bh({ turns: [brainError('refusal')], link: { identityOk: () => true, linkStable: () => true },
    pacing: { ...immediate, fifo: async (fn) => { h.tick(10_000); return fn(); } } });
  h.client('hello', { ts: T_IN - 2 * HOUR + 5000 });
  const r = await h.dana.answer(LEAD, { ts: T_IN - 2 * HOUR + 5000 });
  assert.equal(r.handover, 'missed');
  assert.equal(h.sent().length, 0);
  assert.equal(h.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff'").get(LEAD).reason, 'missed');
  assert.ok(h.notes.of('handover').some((c) => c[2].kind === 'missed'));
});

test('T12 r6 6: a restart during the outage line\'s own send keeps its mark; the sweep retries the brain', async () => {
  const h = bh({ turns: [] });
  const ts = h.client('is it free?');
  // What lastResort left when the process died mid-send: the hold, the flag, and the marked line still pending.
  h.s.updateLead(LEAD, { dana_hold_reason: 'brain_out', dana_hold_until: T_IN + 10 * 60_000, needs_human: 1 });
  h.inbox.insertOutbox({ send_id: 'SND-crash-outage-0001', lead_id: LEAD, jid: CLIENT_JID, text: HANDOVER.en, user_id: null, sender_kind: 'dana', covers_ts: ts });
  h.s.db.prepare("UPDATE wa_outbox SET error = 'outage_line' WHERE send_id = 'SND-crash-outage-0001'").run();
  h.sender.recoverInterrupted(); // the restart
  const row = h.inbox.getOutbox('SND-crash-outage-0001');
  assert.deepEqual([row.status, row.error], ['uncertain', 'outage_line'], 'the start-up recovery keeps the mark');
  const r = h.restart([brainReply('Yes, it is free.')]);
  h.set(T_IN + 10 * 60_000);
  r.dana.sweep();
  await r.dana.flush();
  assert.equal(r.brain.calls.length, 1, 'the brain was retried: the line answered nothing');
  assert.equal(h.sent().at(-1), 'Yes, it is free.');
});

/* ======================================================================================
 * PR-B3 r7 (Codex P1s in the owed-line code): a retry ends only its own hold; a sender rate limit owes the
 * line; the cutoff updates the task actually used; owed retries back off while the link is unstable.
 * ====================================================================================== */

/** A hand-over line deferred as backlog (the link not held): owed_handover, as in r6 4. */
async function owedHandover(h) {
  h.client('a person please', { ts: T_IN - 30 * 60_000 + 1000 });
  await h.dana.answer(LEAD, { ts: T_IN - 30 * 60_000 + 1000 });
  assert.equal(h.lead().dana_hold_reason, 'owed_handover');
}

test('T12 r7 1: an owed retry that times out as the second counted failure keeps the send_failed hold', async () => {
  let stable = false;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable }, evo: () => ({ throws: timeoutErr() }),
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }] });
  h.client('earlier', { ts: T_IN - 3 * HOUR });
  h.danaRow({ covers: T_IN - 3 * HOUR, created: T_IN - 3 * HOUR + 1000, status: 'failed', error: 'http_400' });
  await owedHandover(h);
  stable = true;
  await sweepFor(h, h.now() + 60_000, h.now() + 3 * 60_000);
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['send_failed', null]);
});

test('T12 r7 2: a closing line refused by a full sender minute is owed and goes once capacity frees (and a hand-over line too)', async () => {
  for (const kind of ['privacy', 'person']) {
    const h = bh({ turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind } }] })] });
    for (let i = 0; i < 8; i += 1) assert.equal((await h.sender.sendTo({ jid: `9665000012${String(i).padStart(2, '0')}@s.whatsapp.net`, text: 'staff', kind: 'staff' })).ok, true);
    h.client('hmm');
    await h.dana.answer(LEAD, { ts: h.now() });
    assert.equal(h.sent().filter((t) => t === 'staff').length, 8);
    assert.equal(h.sent().length, 8, `${kind}: the line was refused this minute`);
    assert.equal(h.lead().dana_hold_reason, kind === 'privacy' ? 'owed_closing' : 'owed_handover');
    await sweepFor(h, h.now() + 61_000, h.now() + 3 * 60_000);
    const last = h.sent().at(-1);
    assert.ok(last.endsWith(kind === 'privacy' ? CLOSING.en : HANDOVER.en), `${kind}: ${last}`);
    assert.equal(h.lead().dana_hold_reason, null);
  }
});

test('T12 r7 3: the cutoff sets `missed` on the task actually used, an open request_human task included', async () => {
  // The privacy closing line crosses 2 h inside the queue.
  const late = bh({ at: T_IN - 2 * HOUR - 60_000, link: { identityOk: () => true, linkStable: () => true },
    turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }), brainReply('', { tools: [{ name: 'request_human', args: { kind: 'privacy' } }] })],
    pacing: { ...immediate, fifo: async (fn) => { if (late.now() >= T_IN) late.tick(10_000); return fn(); } } });
  await ask(late, 'a person please');
  assert.equal(late.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff' AND status = 'open'").get(LEAD).reason, 'request_human');
  late.client('what do you keep about me?', { ts: T_IN - 2 * HOUR + 5000 });
  late.set(T_IN);
  await late.dana.answer(LEAD, { ts: T_IN - 2 * HOUR + 5000 });
  assert.equal(late.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff' AND status = 'open'").get(LEAD).reason, 'missed');
  assert.equal(late.lead().dana_off, 1, 'the stop still stops the chat');
});

test('T12 r7: owed retries back off while the link is unstable (60 s doubling, at most 10 min)', async () => {
  const h = bh({ link: { identityOk: () => true, linkStable: () => false },
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }] });
  await owedHandover(h);
  const gaps = [];
  let prev = h.now();
  for (let i = 0; i < 5; i += 1) {
    const until = h.lead().dana_hold_until;
    gaps.push(until - prev);
    h.set(until);
    prev = until;
    h.dana.sweep();
    await h.dana.flush();
  }
  assert.deepEqual(gaps, [60_000, 120_000, 240_000, 480_000, 600_000]);
});

/* ======================================================================================
 * PR-B3 r8 (Claude N7 = Codex P1-3, Codex P1s): owed lines are brain-only; an inbound wake never ends an owed
 * hold; a queued owed retry re-reads its hold; every `missed` hand-over marks the task actually used.
 * ====================================================================================== */

test('LEGACY GUARD (r8 N7): a legacy hand-over line refused rate_limited sets no hold and sends nothing later, even with sweep()', async () => {
  const h = bh({ auto: false, at: NOW, retellAnswer: () => ({ messages: [{ role: 'tool_call_invocation', name: 'request_human', arguments: '{}' }] }) });
  for (let i = 0; i < 8; i += 1) await h.sender.sendTo({ jid: `9665000013${String(i).padStart(2, '0')}@s.whatsapp.net`, text: 'staff', kind: 'staff' });
  await ask(h, 'a person please');
  assert.equal(h.lead().dana_hold_reason, null, 'no owed hold on a legacy chat');
  assert.equal(h.lead().needs_human, 1, "main's hand-over: the flag");
  const before = h.calls.length;
  await sweepFor(h, NOW + 61_000, NOW + 10 * 60_000);
  assert.equal(h.calls.length, before, 'nothing is sent later');
});

test('T12 r8 2 (r9, r10): an inbound wake never ends an owed closing line; the sweep sends it', async () => {
  let stable = false;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable },
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'privacy' } }] }); }] });
  h.client('what do you do with what I sent you', { ts: T_IN - 30 * 60_000 + 1000 });
  await h.dana.answer(LEAD, { ts: T_IN - 30 * 60_000 + 1000 });
  assert.equal(h.lead().dana_hold_reason, 'owed_closing');
  h.set(h.lead().dana_hold_until + 1000);
  // The batch fires before the sweep (r9: the owed line is tried first). It covers its own message (r10), which is
  // backlog with the link not held: it stays owed, never discarded at chat_off.
  assert.deepEqual(await ask(h, 'hello?'), { skipped: 'backlog' });
  assert.equal(h.lead().dana_hold_reason, 'owed_closing', 'the owed hold survives the wake');
  stable = true;
  await sweepFor(h, h.now() + 60_000, h.now() + 5 * 60_000);
  assert.equal(h.sent().length, 1, 'once');
  assert.ok(h.sent()[0].endsWith(CLOSING.en));
  assert.equal(h.lead().dana_hold_reason, null);
});

test('T12 r8 3: a stale queued owed retry re-reads its hold: after the first gets the second counted failure, the second does not send', async () => {
  let stable = false;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable }, evo: () => ({ status: 400 }),
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }] });
  h.client('earlier', { ts: T_IN - 3 * HOUR });
  h.danaRow({ covers: T_IN - 3 * HOUR, created: T_IN - 3 * HOUR + 1000, status: 'failed', error: 'http_400' });
  h.client('a person please', { ts: T_IN - 30 * 60_000 + 1000 });
  await h.dana.answer(LEAD, { ts: T_IN - 30 * 60_000 + 1000 });
  assert.equal(h.lead().dana_hold_reason, 'owed_handover');
  stable = true;
  h.set(h.lead().dana_hold_until);
  const lines = () => h.calls.filter((c) => c.url.includes('/message/')).length;
  const before = lines();
  h.dana.sweep();
  h.dana.answer(LEAD, { ts: h.now(), owed: 'owed_handover' }); // a second retry queued behind the first
  await h.dana.flush();
  assert.equal(lines() - before, 1, 'one attempt; the stale retry saw send_failed and sent nothing');
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['send_failed', null]);
});

test('T12 r8 4: every missed hand-over marks the task actually used — a reused open request_human task too', async () => {
  const h = bh({ at: T_IN - 3 * HOUR, link: { identityOk: () => true, linkStable: () => true },
    turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }), async () => { h.tick(15_000); return brainReply('Sorry for the wait.'); }] });
  await ask(h, 'a person please');
  assert.equal(h.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff' AND status = 'open'").get(LEAD).reason, 'request_human');
  h.client('still there?', { ts: T_IN - 2 * HOUR + 10_000 });
  h.set(T_IN);
  const r = await h.dana.answer(LEAD, { ts: T_IN - 2 * HOUR + 10_000 });
  assert.equal(r.handover, 'missed');
  assert.equal(h.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff' AND status = 'open'").get(LEAD).reason, 'missed');
});

/* ======================================================================================
 * PR-B3 r9 (Claude N8 = Codex P1-1, Codex P1-2): an owed line's due time is its hold's deadline (the 2-h mark
 * included), and a due owed line goes before any new model turn.
 * ====================================================================================== */

test('T12 r9 1 (H1): an owed line deferred by cap_day with the day freeing in 20 h gets exactly one `missed` at 2 h', async () => {
  const pacing = strictTier();
  let raced = false;
  const h = bh({ turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })],
    pacing: { ...pacing, fifo: async (fn) => { if (!raced) { raced = true; h.danaRow({ covers: T_IN - 1, created: T_IN - 1, id: 'LEAD-R058' }); } return fn(); } } });
  fillDay(h, 59, T_IN - DAY + 20 * HOUR); // the 60th turn comes in the queue; the day frees only in 20 h
  await ask(h, 'a person please');
  assert.equal(h.lead().dana_hold_reason, 'owed_handover');
  assert.ok(h.lead().dana_hold_until > T_IN + 19 * HOUR);
  const wakes = await sweepFor(h, T_IN + 60_000, T_IN + 2 * HOUR + 3 * 60_000);
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['person', 'missed'], 'one missed, at the 2-h mark');
  assert.ok(wakes <= 2, `${wakes} wakes`);
  assert.equal(h.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff' AND status = 'open'").get(LEAD).reason, 'missed');
  assert.equal(h.lead().dana_hold_reason, null);
  assert.equal(h.sent().length, 0);
});

test('T12 r9 1: a backlog deferral at 1h59m30s whose back-off is due at 2h00m30s is missed at the 2-h sweep', async () => {
  let stable = true;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable },
    turns: [async () => { stable = false; return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }] });
  const ts = h.client('a person please', { ts: T_IN - 2 * HOUR + 30_000 });
  await h.dana.answer(LEAD, { ts });
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['owed_handover', T_IN + 60_000]);
  h.set(ts + 2 * HOUR + 1000);
  h.dana.sweep();
  await h.dana.flush();
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['person', 'missed']);
  assert.equal(h.lead().dana_hold_reason, null);
});

test('T12 r9 2: a due owed hand-over line goes before any model turn when the client\'s follow-up wakes the chat first', async () => {
  let stable = false;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable },
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }, brainReply('Someone will call you shortly.')] });
  h.client('a person please', { ts: T_IN - 30 * 60_000 + 1000 });
  await h.dana.answer(LEAD, { ts: T_IN - 30 * 60_000 + 1000 });
  assert.equal(h.lead().dana_hold_reason, 'owed_handover');
  stable = true;
  h.set(h.lead().dana_hold_until + 1000);
  await ask(h, 'hello? anyone?');
  await h.dana.flush();
  assert.ok(h.sent()[0].endsWith(HANDOVER.en), 'the owed line went first');
  assert.equal(h.brain.calls[0].batchParts.includes('hello? anyone?'), false, 'no model turn in the run that sent it');
  assert.equal(h.lead().dana_hold_reason, null);
  // r10 (b): the owed line covered only the message it was owed for; the follow-up is answered in the next run.
  assert.equal(h.brain.calls.length, 2);
  assert.deepEqual(h.brain.calls[1].batchParts, ['hello? anyone?']);
  assert.equal(h.sent().length, 2);
});

/* ======================================================================================
 * PR-B3 r10 (Codex P1, Claude P3): the stop check runs before any owed dispatch; an owed line covers only the
 * message it was owed for; an owed line of a chat that left the brain path ends unsent.
 * ====================================================================================== */

/** A hand-over line owed for 'a person please' (deferred as backlog), now due with the link held. */
async function dueOwedHandover(h, setStable) {
  const ts = h.client('a person please', { ts: T_IN - 30 * 60_000 + 1000 });
  await h.dana.answer(LEAD, { ts });
  assert.equal(h.lead().dana_hold_reason, 'owed_handover');
  setStable(true);
  h.set(h.lead().dana_hold_until + 1000);
  return ts;
}

test('T12 r10 1a: a deletion request beats a due owed hand-over: the stop flow wins and the owed line is never sent', async () => {
  let stable = false;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable },
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }, brainReply('never')] });
  await dueOwedHandover(h, (v) => { stable = v; });
  h.client('delete my data');
  await ask(h, 'احذف بياناتي');
  assert.equal(h.lead().dana_off, 1);
  assert.equal(h.sent().length, 1, 'one line: the closing line');
  assert.ok([CLOSING.en, CLOSING.ar].some((l) => h.sent()[0].endsWith(l)), h.sent()[0]);
  assert.equal(h.sent().some((t) => t.endsWith(HANDOVER.en) || t.endsWith(HANDOVER.ar)), false, 'no hand-over line');
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['deletion']);
  assert.equal(h.brain.calls.length, 1, 'no model turn');
  assert.equal(h.lead().dana_hold_reason, null);
});

test('T12 r10 1b: an owed line covers only the message it was owed for; a fresh follow-up stays waiting and is answered as usual', async () => {
  let stable = false;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable },
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }, brainReply('Yes, two covered spaces.')] });
  const owedFor = await dueOwedHandover(h, (v) => { stable = v; });
  await ask(h, 'and is there parking?');
  await h.dana.flush();
  const line = h.s.db.prepare("SELECT covers_ts FROM wa_outbox WHERE sender_kind = 'dana' AND status = 'accepted' ORDER BY created, rowid LIMIT 1").get();
  assert.equal(line.covers_ts, owedFor, 'the owed line covers its own message only');
  assert.ok(h.sent()[0].endsWith(HANDOVER.en));
  assert.equal(h.sent()[1], 'Yes, two covered spaces.', 'the follow-up answered as usual');
  assert.deepEqual(h.brain.calls[1].batchParts, ['and is there parking?']);
});

test('T12 r10 2: an owed line of a chat that left the brain path (auto off, dana_brain 0) ends unsent', async () => {
  let stable = false;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable },
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }] });
  await dueOwedHandover(h, (v) => { stable = v; });
  h.ownerTest.setAuto(LEAD, false);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.sent().length, 0, 'never sent through the brain path');
  assert.equal(h.lead().dana_hold_reason, null);
});

/* ======================================================================================
 * PR-B3 r11 (Codex P1-1, P1-2 = Claude P3-1): every brain bubble re-checks, at send time, for a stop/data request
 * stored after what it covers and for the chat leaving the brain path; ending a hold re-wakes newer messages.
 * ====================================================================================== */

test('T12 r11 1: "delete my data" stored while an owed hand-over waits for its slot: no hand-over line; the stop flow runs', async () => {
  let stable = false;
  let stored = false;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable },
    pacing: { ...immediate, fifo: async (fn) => { if (stable && !stored) { stored = true; h.client('delete my data'); } return fn(); } },
    turns: [async () => { h.tick(2000); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }, brainReply('never')] });
  h.client('a person please', { ts: T_IN - 30 * 60_000 + 1000 });
  await h.dana.answer(LEAD, { ts: T_IN - 30 * 60_000 + 1000 });
  assert.equal(h.lead().dana_hold_reason, 'owed_handover');
  stable = true;
  h.set(h.lead().dana_hold_until + 1000);
  h.dana.sweep();
  await h.dana.flush();
  assert.equal(h.sent().some((t) => t.endsWith(HANDOVER.en)), false, 'no hand-over line');
  assert.equal(h.sent().length, 1);
  assert.ok(h.sent()[0].endsWith(CLOSING.en));
  assert.equal(h.lead().dana_off, 1);
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['deletion']);
});

test('T12 r11 1: a model answer waiting in the FIFO is dropped when a stop request comes in; the stop flow runs', async () => {
  let stored = false;
  const h = bh({ pacing: { ...immediate, fifo: async (fn) => { if (!stored) { stored = true; h.tick(1000); h.client('stop replying please'); } return fn(); } },
    turns: [brainReply('Villas start from the published prices on our site.'), brainReply('never')] });
  await ask(h, 'what villas do you have?');
  await h.dana.flush();
  assert.equal(h.sent().length, 1, 'the answer never went');
  assert.ok(h.sent()[0].endsWith(CLOSING.en));
  assert.equal(h.lead().dana_off, 1);
  assert.equal(h.brain.calls.length, 1, 'the stop flow makes no model call');
});

test('T12 r11 1 (amended r23): a chat that leaves auto mode while its bubble is queued gets no brain bubble; its batch goes to the new route', async () => {
  const h = bh({ pacing: { ...immediate, fifo: async (fn) => { h.ownerTest.setAuto(LEAD, false); return fn(); } }, turns: [brainReply('Of course.')] });
  await ask(h, 'hello');
  await h.dana.flush();
  assert.ok(!h.sent().some((t) => t === 'Of course.' || t.endsWith(' Of course.')), 'no brain bubble');
  // r23 N13: re-queued, the legacy path answers the batch (it was silently dropped before).
  assert.equal(h.retell.completions.length, 1);
  assert.equal(h.sent().length, 1);
});

test('T12 r11 2: when an owed line ends as missed, a newer waiting question is re-woken and answered at its own pace', async () => {
  let stable = true;
  const h = bh({ link: { identityOk: () => true, linkStable: () => stable },
    turns: [async () => { stable = false; return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }, brainReply('Yes, two covered spaces.')] });
  const a = h.client('a person please', { ts: T_IN - 2 * HOUR + 30_000 });
  await h.dana.answer(LEAD, { ts: a });
  assert.equal(h.lead().dana_hold_reason, 'owed_handover');
  h.tick(10_000);
  await ask(h, 'and is there parking?');
  assert.equal(h.brain.calls.length, 1, 'the owed line is not due yet: the question waits');
  h.set(h.lead().dana_hold_until);
  h.dana.sweep();
  await h.dana.flush();
  assert.ok(h.notes.of('handover').some((c) => c[2].kind === 'missed'), 'missed for the original');
  assert.ok(h.sent().at(-1).endsWith('Yes, two covered spaces.'), 'the parking question answered after the missed');
});

/* ======================================================================================
 * PR-B3 r12 (Codex P1-1, P1-2 = Claude P3): "newer than the covered message" is by (ts, insertion order), never ts
 * alone; the stop decision scans every waiting message, not the batch's newest ten.
 * ====================================================================================== */

test('T12 r12 1: a "delete my data" in the same second as the covered question, stored after the batch read, drops the answer; the stop flow runs', async () => {
  let q;
  const h = bh({ turns: [async () => { h.client('delete my data', { ts: q }); return brainReply('Sure, here are the details.'); }, brainReply('never')] });
  q = h.client('what villas do you have?');
  await h.dana.answer(LEAD, { ts: q });
  await h.dana.flush();
  assert.equal(h.sent().some((t) => t.includes('Sure, here are the details.')), false, 'the answer never went');
  assert.equal(h.sent().length, 1);
  assert.ok(h.sent()[0].endsWith(CLOSING.en));
  assert.equal(h.lead().dana_off, 1);
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['deletion']);
});

test('T12 r12 1: a follow-up in the same second as an answered question is not swallowed by the answer', async () => {
  const h = bh({ turns: [brainReply('Of course.'), brainReply('It is from the published price.')] });
  const q = h.client('do you have villas?');
  await h.dana.answer(LEAD, { ts: q });
  h.client('and the price?', { ts: q }); // same second, stored after the answer
  await h.dana.answer(LEAD, { ts: q });
  assert.equal(h.brain.calls.length, 2, 'the follow-up was still waiting');
  assert.deepEqual(h.brain.calls[1].batchParts, ['and the price?']);
});

test('T12 r12 2: the stop check scans every waiting message, not the newest ten: "delete my data" then 10 more → no model call', async () => {
  const h = bh({ turns: [brainReply('never')] });
  h.client('delete my data', { ts: T_IN - 11_000 });
  for (let i = 1; i <= 10; i += 1) h.client(`m${i}`, { ts: T_IN - 11_000 + i * 1000 });
  await h.dana.answer(LEAD, { ts: T_IN - 1000 });
  assert.equal(h.brain.calls.length, 0);
  assert.equal(h.lead().dana_off, 1);
  assert.ok(h.sent()[0].endsWith(CLOSING.en));
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['deletion']);
});

/* ======================================================================================
 * PR-B3 r13 (Codex P1s/P2, Claude P3-2): "stored after the covered message" is insertion order alone on a brain
 * chat; the stop check runs again before the commit hook; the mark survives a failure in one write; the legacy
 * stop scan stays the legacy batch.
 * ====================================================================================== */

test('T12 r13 1: a backfilled "delete my data" stamped before the question (higher rowid, older ts) is not swallowed: the answer drops, the stop flow runs', async () => {
  let q;
  let done = false;
  const backfill = { refresh: async () => { if (!done && q) { done = true; h.client('delete my data', { ts: q - 1000 }); } } };
  const h = bh({ backfill, turns: [brainReply('Sure, here are the details.'), brainReply('never')] });
  q = h.client('what villas do you have?');
  await h.dana.answer(LEAD, { ts: q });
  await h.dana.flush();
  assert.equal(h.sent().some((t) => t.includes('Sure, here are the details.')), false);
  assert.equal(h.sent().length, 1);
  assert.ok(h.sent()[0].endsWith(CLOSING.en));
  assert.equal(h.lead().dana_off, 1);
});

test('T12 r13 2: a stop request stored while the brain works skips the commit hook (no booking) and runs the stop flow', async () => {
  const commit = fakeCommit({ bubbles: [{ kind: 'text', text: 'Your viewing is booked ✅', bookingId: 'BK-1' }], booking: { bookingId: 'BK-1' } }, { afterSend: () => ({ told: true }) });
  const h = bh({ commit, turns: [async () => { h.tick(1000); h.client('stop replying'); return brainReply('Booking it.', { tools: [{ name: 'book_viewing', args: {} }] }); }, brainReply('never')] });
  await ask(h, 'Monday 14:00 please, I am Khalid');
  await h.dana.flush();
  assert.equal(commit.calls.pre.length, 0, 'no commit: no calendar event');
  assert.equal(commit.calls.after.length, 0);
  assert.equal(h.sent().some((t) => t.includes('booked')), false, 'no confirmation');
  assert.ok(h.sent().at(-1).endsWith(CLOSING.en));
  assert.equal(h.lead().dana_off, 1);
});

test('T12 r13 3: an unsure send keeps its mark and its reason in one write', async () => {
  const h = bh({ turns: [brainReply('Of course.')], evo: () => ({ throws: timeoutErr() }) });
  const q = h.client('hello');
  await h.dana.answer(LEAD, { ts: q });
  const row = h.s.db.prepare("SELECT status, error FROM wa_outbox WHERE sender_kind = 'dana'").get();
  assert.equal(row.status, 'uncertain');
  assert.match(row.error, /^cov:\d+\|timeout$/, row.error);
  const o = bh({ turns: [brainError('quota')], evo: () => ({ throws: timeoutErr() }) });
  await ask(o, 'is it free?');
  assert.equal(o.s.db.prepare("SELECT error FROM wa_outbox WHERE sender_kind = 'dana'").get().error, 'outage_line|timeout');
  assert.equal(o.dana.health().breaker, false);
});

test('LEGACY GUARD (r13): the legacy stop scan is the legacy batch (the newest ten): an old "stop?" outside it does nothing', async () => {
  const h = bh({ auto: false, at: NOW });
  h.client('stop?', { ts: NOW - 20 * 60_000 });
  for (let i = 1; i <= 10; i += 1) h.client(`question ${i}`, { ts: NOW - 20 * 60_000 + i * 1000 });
  await h.dana.answer(LEAD, { ts: NOW - 20 * 60_000 + 10_000 });
  assert.equal(h.lead().dana_off, 0);
  assert.equal(h.retell.completions.length, 1, 'answered as on main');
});

/* ======================================================================================
 * PR-B3 r14, two invariants. I1 stop first: on the brain path the stop scan of every waiting message runs before
 * freshness, missed, backlog, caps, holds and owed checks. I2 one batch builder: pending is in rowid order, the batch
 * is its prefix (presented in ts order), aged by its newest ts and covered by its highest rowid.
 * ====================================================================================== */

test('T12 r14 I1: a deletion request hours older than the question (backfilled behind it) gives the closing line, dana_off and the stopped note, never missed', async () => {
  let q;
  let done = false;
  const backfill = { refresh: async () => { if (!done && q) { done = true; h.client('delete my data', { ts: q - 2 * HOUR - 60_000 }); } } };
  const h = bh({ backfill, turns: [brainReply('Sure, here are the details.'), brainReply('never')] });
  q = h.client('what villas do you have?');
  await h.dana.answer(LEAD, { ts: q });
  await h.dana.flush();
  assert.equal(h.sent().some((t) => t.includes('Sure, here are the details.')), false);
  assert.ok(h.sent().at(-1).endsWith(CLOSING.en), 'the closing line');
  assert.equal(h.lead().dana_off, 1);
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['deletion']);
  assert.equal(h.notes.of('handover').some((c) => c[2].kind === 'missed'), false, 'never missed');
});

test('T12 r14 I1: a stop request is honoured over an active hold and an old batch', async () => {
  const h = bh({ lead: { dana_hold_reason: 'cap_chat', dana_hold_until: T_IN + 30 * 60_000 }, turns: [brainReply('never')] });
  h.client('is the villa free?', { ts: T_IN - 3 * HOUR });
  await ask(h, 'stop');
  assert.equal(h.lead().dana_off, 1);
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['stop']);
  assert.ok(h.sent().at(-1).endsWith(CLOSING.en));
  assert.equal(h.brain.calls.length, 0);
});

test('T12 r14 I2 (amended r15): two backfilled messages: the fresh one is answered, the one past 2 h is `missed`; none is marked covered unseen', async () => {
  const h = bh({ turns: [brainReply('Of course.')] });
  for (let i = 0; i < 25; i += 1) h.client(`earlier ${i}`, { ts: T_IN - 4 * HOUR + i * 5 * 60_000 });
  const maxRid = h.s.db.prepare("SELECT MAX(rowid) AS r FROM wa_messages WHERE lead_id = ?").get(LEAD).r;
  h.danaRow({ covers: T_IN - 4 * HOUR + 24 * 5 * 60_000, created: T_IN - 2 * HOUR });
  h.s.db.prepare("UPDATE wa_outbox SET error = ? WHERE sender_kind = 'dana'").run(`cov:${maxRid}`);
  h.client('recent question', { ts: T_IN - 60_000 });
  h.client('an old one the backfill found', { ts: T_IN - 5 * HOUR });
  await h.dana.answer(LEAD, { ts: T_IN - 60_000 });
  // r15: a message past its 2-h mark is never in a batch; it is handed over as `missed`, and stays uncovered.
  assert.deepEqual(h.brain.calls[0].batchParts, ['recent question']);
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed']);
  const cov = h.s.db.prepare("SELECT error FROM wa_outbox WHERE sender_kind = 'dana' ORDER BY created DESC LIMIT 1").get().error;
  const oldRid = h.s.db.prepare("SELECT rowid AS r FROM wa_messages WHERE text = 'an old one the backfill found'").get().r;
  assert.ok(Number(String(cov).replace(/^cov:/, '').split('|')[0]) < oldRid, 'the backfilled old message is not covered by the answer');
});

test('T12 r14 I2: a batch over the cap takes the first ten by rowid; the rest stays pending and is answered next', async () => {
  const h = bh({ turns: [brainReply('First ten.'), brainReply('The last two.')] });
  for (let i = 1; i <= 12; i += 1) h.client(`q${i}`, { ts: T_IN - 12_000 + i * 1000 });
  await h.dana.answer(LEAD, { ts: T_IN });
  await h.dana.flush();
  assert.deepEqual(h.brain.calls[0].batchParts, Array.from({ length: 10 }, (_, i) => `q${i + 1}`));
  assert.deepEqual(h.brain.calls[1].batchParts, ['q11', 'q12'], 'the rest stayed pending and got its own turn');
});

/* ======================================================================================
 * PR-B3 r15 (Codex P0/P1s, Claude N9): every pending message is masked as one series before the batch cap; an
 * expired prefix never strands a fresh question; a stop request is always recorded, with or without its line.
 * ====================================================================================== */

test('T12 r15 1 (P0): a phone split across the batch cap never reaches OpenAI (every pending message masked as one series)', async () => {
  const { brain, bodies } = realBrain([reply200('Of course.')]);
  const h = bh({ brain });
  for (let i = 1; i <= 9; i += 1) h.client(`question number ${'one two three four five six seven eight nine'.split(' ')[i - 1]}`, { ts: T_IN - 20_000 + i * 1000 });
  h.client('please call me on 050', { ts: T_IN - 10_000 });
  h.client('123 4567 thanks', { ts: T_IN - 9000 });
  await h.dana.answer(LEAD, { ts: T_IN - 9000 });
  assert.equal(bodies.length, 1);
  const raw = JSON.stringify(bodies[0].filter((x) => x.role !== 'system'));
  assert.doesNotMatch(raw, /050|123|4567/, 'no digit run of the number in the request');
});

test('T12 r15 2: an expired prefix never strands a fresh question: one `missed` for the expired set, the question answered', async () => {
  const h = bh({ turns: [brainReply('Yes, it is available.'), brainReply('never')] });
  for (let i = 0; i < 10; i += 1) h.client(`old message ${i}`, { ts: T_IN - 3 * HOUR + i * 60_000 });
  const q = h.client('is the villa available?', { ts: T_IN - 60_000 });
  await h.dana.answer(LEAD, { ts: q });
  await h.dana.flush();
  assert.deepEqual(h.brain.calls[0].batchParts, ['is the villa available?']);
  assert.ok(h.sent().at(-1).endsWith('Yes, it is available.'));
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed'], 'exactly one missed for the expired set');
  h.tick(60_000);
  await h.dana.answer(LEAD, { ts: q });
  assert.equal(h.notes.of('handover').length, 1, 'no repeat');
});

test('T12 r15 3 (Q1): a stop request while Dana is off is recorded; switched on 2 days later, no brain answer', async () => {
  const h = bh({ enabled: false, turns: [brainReply('never')] });
  await ask(h, 'stop');
  assert.equal(h.sent().length, 0, 'no line while Dana is off');
  assert.deepEqual([h.lead().dana_off, h.lead().needs_human], [1, 1], 'recorded');
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['stop']);
  h.tick(2 * DAY);
  h.team.setSetting('dana_enabled', '1');
  await ask(h, 'hello?');
  assert.equal(h.brain.calls.length, 0, 'no brain answer: the chat stays stopped');
});

test('T12 r15 3 (Q1): a stop request while a person is active is recorded; 2 days later, no brain answer', async () => {
  const h = bh({ lead: { last_human_out_ts: T_IN - HOUR }, turns: [brainReply('never')] });
  await ask(h, 'stop');
  assert.equal(h.sent().length, 0);
  assert.equal(h.lead().dana_off, 1);
  h.tick(2 * DAY);
  await ask(h, 'hello?');
  assert.equal(h.brain.calls.length, 0);
});

test('T12 r15 3: a team member replies before the batch fires (found by the refresh): no closing line, the stop recorded', async () => {
  let stop;
  const backfill = { refresh: async () => { if (stop) h.staff('I will take care of it.', stop + 1000); } };
  const h = bh({ backfill, turns: [brainReply('never')] });
  stop = h.client('delete my data');
  await h.dana.answer(LEAD, { ts: stop });
  assert.equal(h.sent().length, 0, 'no closing line over the person');
  assert.deepEqual([h.lead().dana_off, h.lead().needs_human], [1, 1]);
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['deletion']);
});

test('T12 r15 3: "Let the AI answer again" still undoes a stop recorded without a line', async () => {
  const h = bh({ enabled: false, turns: [brainReply('Yes, there is a bus stop nearby.')] });
  await ask(h, 'do not contact the neighbours yet');
  assert.equal(h.lead().dana_off, 1);
  h.team.setSetting('dana_enabled', '1');
  h.tick(60_000);
  // The dashboard button: the lead row and its audit row (routes.mjs inboxAnswerAgain), nothing else.
  h.s.updateLead(LEAD, { dana_off: 0, dana_hold_until: null, dana_hold_reason: null });
  h.s.db.prepare("INSERT INTO audit_log (id, ts, user_id, action, target, meta) VALUES ('AUD-1', ?, 'USR-x', 'dana_chat', ?, ?)")
    .run(h.now(), LEAD, JSON.stringify({ dana_off: 0, dana_hold_until: null, dana_hold_reason: null }));
  h.tick(60_000);
  await ask(h, 'is there a bus stop near the villa?');
  assert.equal(h.lead().dana_off, 0);
  assert.ok(h.sent().at(-1).endsWith('Yes, there is a bus stop nearby.'));
});

test('T12 r15 2: a fresh "a person please" after an expired set still gets its hand-over line (the missed flag went with no line)', async () => {
  const h = bh({ turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })] });
  h.client('old message', { ts: T_IN - 3 * HOUR });
  const q = h.client('a person please', { ts: T_IN - 60_000 });
  await h.dana.answer(LEAD, { ts: q });
  assert.equal(h.sent().length, 1, 'the hand-over line');
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed', 'person']);
  assert.equal(h.s.db.prepare("SELECT COUNT(*) AS n FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff'").get(LEAD).n, 1, 'one task, reused');
});

test('T12 r15 2: after a restart the expired set is not handed over again (read from the task)', async () => {
  const h = bh({ turns: [brainReply('never'), brainReply('Yes.')] });
  h.client('old message', { ts: T_IN - 3 * HOUR });
  await h.dana.answer(LEAD, { ts: T_IN - 3 * HOUR });
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed']);
  const r = h.restart([brainReply('never')]);
  h.tick(60_000);
  await r.dana.answer(LEAD, { ts: T_IN - 3 * HOUR });
  assert.equal(r.notes.of('handover').length, 0, 'no repeat after the restart');
  assert.equal(r.brain.calls.length, 0);
});

/* ======================================================================================
 * PR-B3 r16 (Codex P0 + P1s, Claude N10), four general rules: G1 masking in true send order; G2 the stop scope is
 * every client message of 24 h after the last "answer again" (never coverage or a staff reply), and pendingFor takes
 * the same bound; G3 a person active means no closing line, whatever the hold; G4 a `missed` records the messages it
 * covered (rowid), and the dedupe reads that.
 * ====================================================================================== */

test('T12 r16 G1 (P0): a backfilled middle message is masked next to its neighbours (true send order, not history then batch)', async () => {
  const { brain, bodies } = realBrain([reply200('Of course.')]);
  const h = bh({ brain });
  h.client('please call me on 050', { ts: T_IN - 10 * 60_000 });
  h.client('Is the villa available?', { ts: T_IN - 8 * 60_000 });
  const ridC = h.s.db.prepare('SELECT MAX(rowid) AS r FROM wa_messages WHERE lead_id = ?').get(LEAD).r;
  h.danaRow({ covers: T_IN - 8 * 60_000, created: T_IN - 7 * 60_000, error: `cov:${ridC}` });
  // The middle message arrives late (a backfill): its rowid is the newest, its ts between the two.
  const b = h.client('123 4567 thanks', { ts: T_IN - 9 * 60_000 });
  await h.dana.answer(LEAD, { ts: b });
  assert.equal(bodies.length, 1);
  const raw = JSON.stringify(bodies[0].filter((x) => x.role !== 'system'));
  assert.match(raw, /villa/, 'the history reached the model');
  assert.doesNotMatch(raw, /050|123|4567/, 'no digit run of the number in the request');
});

test('T12 r16 G2 (Codex P1-1): a stop request and a staff reply both stored before the batch fires: the stop is still recorded', async () => {
  const h = bh({ turns: [brainReply('never')] });
  const ts = h.client('delete my data');
  h.staff('We will look into it.', ts + 1000);
  h.tick(2000);
  await h.dana.answer(LEAD, { ts });
  assert.equal(h.sent().length, 0, 'a person is active: no closing line');
  assert.deepEqual([h.lead().dana_off, h.lead().needs_human], [1, 1]);
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['deletion']);
  assert.equal(h.brain.calls.length, 0);
});

/** The dashboard's "Let the AI answer again" (routes.mjs inboxAnswerAgain): the lead row and its audit row, nothing else. */
function answerAgain(h, ts = h.now(), id = 'AUD-1') {
  h.s.updateLead(LEAD, { dana_off: 0, dana_hold_until: null, dana_hold_reason: null });
  h.s.db.prepare("INSERT INTO audit_log (id, ts, user_id, action, target, meta) VALUES (?, ?, 'USR-x', 'dana_chat', ?, ?)")
    .run(id, ts, LEAD, JSON.stringify({ dana_off: 0, dana_hold_until: null, dana_hold_reason: null }));
}

test('T12 r16 G2 (Claude N10, R3a): after the button, a stop-honouring model never sees the pre-button stop again', async () => {
  const seen = [];
  const honouring = (input) => {
    const parts = input.batchParts ?? [input.batchText];
    seen.push(parts);
    return parts.some((p) => /stop/i.test(p)) ? brainReply('Okay.', { tools: [{ name: 'request_human', args: { kind: 'stop' } }] }) : brainReply('Hello! How can I help?');
  };
  const h = bh({ enabled: false, turns: [honouring, honouring] });
  await ask(h, 'please stop replying to me');
  assert.equal(h.lead().dana_off, 1);
  h.team.setSetting('dana_enabled', '1');
  h.tick(5 * 60_000);
  answerAgain(h);
  h.tick(60_000);
  await ask(h, 'hello?');
  assert.deepEqual(seen, [['hello?']], 'the model saw only what came after the button');
  assert.doesNotMatch(JSON.stringify(h.brain.calls[0]), /please stop replying/, 'no pre-button client text in the request, history included');
  assert.equal(h.lead().dana_off, 0);
  assert.equal(h.notes.of('stopped').length, 1, 'no second stopped note');
  assert.equal(h.sent().length, 1);
  assert.ok(h.sent()[0].endsWith('Hello! How can I help?'), 'no closing line');
});

test('T12 r16 G2 (R3c): a stop sent in the same second as the button, after it, still trips (second precision)', async () => {
  const h = bh({ turns: [brainReply('never')] });
  const second = Math.floor(h.now() / 1000) * 1000 + 1000;
  answerAgain(h, second + 500);
  h.set(second + 900);
  await h.dana.answer(LEAD, { ts: h.client('stop', { ts: second }) });
  assert.equal(h.lead().dana_off, 1);
  assert.equal(h.brain.calls.length, 0);
});

test('T12 r16 G3 (Codex P1-2): staff wrote during a brain_out hold, then the client says "stop": no closing line, the stop recorded', async () => {
  const h = bh({ turns: [brainReply('never')], lead: { dana_hold_reason: 'brain_out', dana_hold_until: T_IN + 5 * 60_000, last_human_out_ts: T_IN - 60_000 } });
  h.staff('I am here to help.', T_IN - 60_000);
  h.tick(1000);
  await ask(h, 'stop');
  assert.equal(h.sent().length, 0, 'no line while a person is active');
  assert.deepEqual([h.lead().dana_off, h.lead().needs_human], [1, 1]);
  assert.deepEqual(h.notes.of('stopped').map((c) => c[2]), ['stop']);
});

test('T12 r16 G3: the FIFO gate of a closing line applies the same 24-h person check', async () => {
  let stopTs;
  const h = bh({ turns: [brainReply('never')], pacing: { ...immediate, fifo: async (fn) => {
    h.staff('On it.', stopTs - 5000);
    h.s.updateLead(LEAD, { last_human_out_ts: stopTs - 5000 });
    return fn();
  } } });
  stopTs = h.client('stop');
  await h.dana.answer(LEAD, { ts: stopTs });
  assert.equal(h.sent().length, 0, 'the person found in the queue stops the closing line');
  assert.equal(h.lead().dana_off, 1, 'the stop stays recorded');
});

test('T12 r16 G4 (Codex P1-3): a newly backfilled older message gets its own `missed` after an earlier missed task was closed', async () => {
  const h = bh({ turns: [] });
  // 09:30 when it is 12:00: missed.
  h.client('first question', { ts: T_IN - 2.5 * HOUR });
  await h.dana.answer(LEAD, { ts: T_IN - 2.5 * HOUR });
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed']);
  // Staff closes the task without a WhatsApp reply.
  h.tick(5 * 60_000);
  h.s.db.prepare("UPDATE lead_tasks SET status = 'done', updated = ?, done_by = 'USR-x' WHERE lead_id = ? AND kind = 'handoff'").run(h.now(), LEAD);
  h.s.updateLead(LEAD, { needs_human: 0 });
  // A later poll stores a message sent at 09:45 that was never seen.
  h.tick(5 * 60_000);
  const late = h.client('second question', { ts: T_IN - 2.25 * HOUR });
  await h.dana.answer(LEAD, { ts: late });
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed', 'missed'], 'its own missed');
  const open = h.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff' AND status = 'open'").get(LEAD);
  assert.equal(open?.reason, 'missed', 'an open task again');
  // And nothing repeats for what is recorded.
  h.tick(60_000);
  await h.dana.answer(LEAD, { ts: late });
  assert.equal(h.notes.of('handover').length, 2);
});

/* ======================================================================================
 * PR-B3 r17 (Codex P0, P1): masking runs over every client row of the window before the history LIMIT; a bare
 * domain or path is a link (the allowance and the host allow-list), ordinary text is not.
 * ====================================================================================== */

test('T12 r17 1 (P0): a number split at the history LIMIT is masked with both halves (masking before the 10-row cut)', async () => {
  const { brain, bodies } = realBrain([reply200('Of course.')]);
  const h = bh({ brain });
  const words = 'one two three four five six seven eight nine'.split(' ');
  // The first half is the 11th-newest history row, the second half the 10th: just inside the model's window.
  h.client('please call me on 050', { ts: T_IN - 30 * 60_000 });
  h.client('123 4567', { ts: T_IN - 29 * 60_000 });
  for (let i = 0; i < 9; i += 1) h.client(`question ${words[i]}`, { ts: T_IN - 28 * 60_000 + i * 60_000 });
  const rid = h.s.db.prepare('SELECT MAX(rowid) AS r FROM wa_messages WHERE lead_id = ?').get(LEAD).r;
  h.danaRow({ covers: T_IN - 28 * 60_000 + 8 * 60_000, created: T_IN - 15 * 60_000, error: `cov:${rid}` });
  const q = h.client('and the price?', { ts: T_IN - 60_000 });
  await h.dana.answer(LEAD, { ts: q });
  assert.equal(bodies.length, 1);
  const raw = JSON.stringify(bodies[0].filter((x) => x.role !== 'system'));
  assert.match(raw, /question nine/, 'the history reached the model');
  assert.doesNotMatch(raw, /050|123|4567/, 'no digit run of the number in the request');
});

test('T12 r17 2 (P1): a bare www link on a first reply (no link allowed) goes', async () => {
  const h = bh({ turns: [brainReply('You can reach our team any time. Details: www.example.com/contact')] });
  await ask(h, 'Hi');
  assert.equal(h.sent().length, 1);
  assert.doesNotMatch(h.sent()[0], /example\.com|www\./);
  assert.match(h.sent()[0], /You can reach our team any time\./);
});

test('T12 r17 2 (P1): a later reply keeps Bona\'s own bare domain within the allowance and strips an off-site one', async () => {
  const h = bh({ turns: [brainReply('Hello! How can I help?'), brainReply('Photos are on bona.azoz.uk/villas/1 and more at example.com/villas today.'), brainReply('Also see bona.azoz.uk/a and bona.azoz.uk/b and bona.azoz.uk/c please.')] });
  await ask(h, 'Hi');
  h.tick(60_000);
  await ask(h, 'any photos?');
  assert.match(h.sent()[1], /bona\.azoz\.uk\/villas\/1/, 'own bare domain kept');
  assert.doesNotMatch(h.sent()[1], /example\.com/, 'off-site bare domain stripped');
  h.tick(60_000);
  await ask(h, 'more?');
  assert.equal((h.sent()[2].match(/bona\.azoz\.uk\//g) ?? []).length, MAX_LINKS, 'own bare links count toward the allowance');
});

test('T12 r17 2: ordinary text ("3.5 million", "e.g.", a.m.) is never taken for a domain; bare domains and paths are', () => {
  for (const t of ['The price is 3.5 million, e.g. with a 10% deposit.', 'Viewings start at 10 a.m. or 4 p.m., i.e. daily.',
    'Write to info@bona.azoz.uk any time.', 'Plot 12.5 x 30.2 m, U.S. style, etc.', 'السعر 3.5 مليون']) {
    assert.deepEqual(linksIn(t), [], t);
  }
  assert.deepEqual(linksIn('See www.example.com/contact now'), ['www.example.com/contact']);
  assert.deepEqual(linksIn('More at example.com/villas today.'), ['example.com/villas']);
  assert.deepEqual(linksIn('Visit example.com.sa or bona.azoz.uk/v/1.'), ['example.com.sa', 'bona.azoz.uk/v/1.']);
  assert.deepEqual(linksIn('Go to https://example.com/x and www.example.org'), ['https://example.com/x', 'www.example.org']);
});

test('T12 r17 2: a first reply with ordinary text and an e-mail address goes unchanged', async () => {
  const text = 'Viewings start in the morning, e.g. on Sunday at nine a.m. Write to info@bona.azoz.uk any time.';
  const h = bh({ turns: [brainReply(text)] });
  await ask(h, 'Hi');
  assert.ok(h.sent()[0].endsWith(text), h.sent()[0]);
});

/* ======================================================================================
 * PR-B3 r18 (Codex P1s, Claude P3): a bare link is matched by its WHOLE host (a prefix never passes the allow-list);
 * the first-reply exception reads the same matcher, so an e-mail address is never "the client pointed at a home".
 * ====================================================================================== */

test('T12 r18 1: linksIn takes the whole host; ordinary text (Claude\'s links probe) still never matches', () => {
  const none = [
    'Villas start from SAR 3.5 million.', 'السعر ٣.٥ مليون ريال', 'المساحة 3.5 م', 'Unit B08-19 is on floor 8.', 'Email us at info@bona-real-estate.com please',
    'Viewings at 10.30 or 14.00', 'Near King Abdullah St. and Tahlia', 'e.g. a villa, i.e. detached, from 9 a.m. to 5 p.m.', 'U.S. buyers welcome',
    'Version 2.0, plot no.12, Mr.Smith, etc.)', 'It is available.Contact us', 'BONA-W005 and BONA-001', 'Call +966 50 000 0012',
    'The villa.Co-owned', 'سعر الفيلا 2.950.000 ريال', 'see 1.5bn', 'price is 3.5m SAR', 'Dr. Ahmed',
  ];
  for (const t of none) assert.deepEqual(linksIn(t), [], t);
  const hosts = (t) => linksIn(t).map((l) => l.replace(/^https?:\/\//i, '').split(/[/:?#]/)[0].toLowerCase());
  assert.deepEqual(hosts('see bona-real-estate.com.au/contact'), ['bona-real-estate.com.au']);
  assert.deepEqual(hosts('see bona-real-estate.com.evil.io now'), ['bona-real-estate.com.evil.io']);
  assert.deepEqual(hosts('see x.bona-real-estate.com.au'), ['x.bona-real-estate.com.au']);
  for (const t of ['Visit maps.bona-real-estate.com/abc', 'See example.sa/villas/1', 'bona-real-estate.com.sa/path', 'WWW.EXAMPLE.COM',
    'tinyurl.com/xyz', 'bit.ly/abc', 'example.estate', 'something.club', 'bona.azoz.uk/properties/x/', '(www.bona-real-estate.com)', 'link: bona-real-estate.com.']) {
    assert.equal(linksIn(t).length, 1, t);
  }
});

test('T12 r18 1 (Codex P1-1): a later reply strips a host that only starts like Bona\'s', async () => {
  const text = 'Our partners: bona-real-estate.com.au/contact and bona-real-estate.com.evil.io and x.bona-real-estate.com.au today.';
  const h = bh({ turns: [brainReply('Hello! How can I help?'), brainReply(text), brainReply('See bona-real-estate.com/villas for photos.')] });
  await ask(h, 'Hi');
  h.tick(60_000);
  await ask(h, 'any partners?');
  assert.doesNotMatch(h.sent().join('\n'), /bona-real-estate\.com\.au|evil\.io/, h.sent().join(' | '));
  h.tick(60_000);
  await ask(h, 'photos?');
  assert.match(h.sent().at(-1), /bona-real-estate\.com\/villas/, 'Bona\'s own host stays within the allowance');
});

test('T12 r18 2 (Codex P1-2): an e-mail address with Bona\'s domain is not the client pointing at a home: the first reply has no link', async () => {
  const homes = inventory.all().slice(0, 3);
  const h = bh({ turns: [brainReply('Yes, that is our e-mail. Here are some homes.', { tools: [{ name: 'search_properties', result: { results: homes.map((l) => ({ id: l.id, slug: l.slug })) } }] })] });
  await ask(h, 'Is info@bona-real-estate.com your email?');
  assert.equal(h.sent().length >= 1, true);
  assert.equal((h.sent().join('\n').match(/https:\/\//g) ?? []).length, 0, 'a first reply: no link');
});

/* ======================================================================================
 * PR-B3 r19 (Claude N11, Codex P1s): ONE rule for a bare host (a scheme or www.; a path or port with any letter
 * TLD; no path with a listed TLD; 3+ labels ending in 2 letters), and links are removed by their position.
 * ====================================================================================== */

test('T12 r19: linksIn — abbreviations are text, every should-match row of links-probe-r19 is a link', () => {
  const text = ['1200 sq.ft villa', 'about 1,200 sq.ft.', 'ref.no BONA-001', 'Tel.no 0126', 'Dr.Al Harbi will meet you', 'Mr.Al Saud', 'Sun.Mo',
    'ok.so what next', 'Qty.ok', 'vs.us', 'Inc.co', 'Co.ltd', 'No.of rooms: 5', 'Bldg.no 4', 'flr.no 2', 'Rd.no 5', 'Apt.no 3', '3 B.R. villa', 'plot no.12',
    'Ph.D holder', 'approx.20 km', 'St.Al-Andalus road', 'Blk.A', 'Ext.21', 'see pg.12', 'Al.Rawdah', 'Abhur.North', 'from 9 a.m.to 5 p.m.',
    'e.g. a villa, i.e. detached, 9 a.m., U.S. buyers', 'info@bona-real-estate.com', '10.30 or 14.00', 'BONA-W005', 'Unit B08-19'];
  for (const t of text) assert.deepEqual(linksIn(t), [], t);
  for (const t of ['bona-real-estate.com.au/x', 'maps.bona-real-estate.com/abc', 'example.sa/villas/1', 'store.shop', 'example.estate', 'something.club',
    'www.x.y', 'bit.ly/abc', 'WWW.EXAMPLE.COM', 'example.com:8080/a', 'example.finance/contact', 'x.com.au', 'example.co.uk', 'bona-real-estate.com.au',
    'x.bona-real-estate.com.au', 'https://example.finance', 'Located in Al-Rawdah.in the north']) {
    assert.equal(linksIn(t).length, 1, t);
  }
});

test('T12 r19 (Claude N11, T1): a later reply with common abbreviations goes through unchanged', async () => {
  for (const text of ['The villa is 1,200 sq.ft with a private pool.', 'Plot ref.no BONA-001 is in Obhur; Dr.Al Harbi will show it.', 'Viewing slots: Sun.Mo 10:00 or Tue 14:00.']) {
    const h = bh({ turns: [brainReply('Hello! How can I help?'), brainReply(text)] });
    await ask(h, 'hi');
    h.tick(60_000);
    await ask(h, 'tell me more');
    assert.equal(h.sent()[1], text);
  }
});

test('T12 r19 (Codex P1-1): links go by position — on a first reply the e-mail address stays whole and the standalone link goes', async () => {
  const h = bh({ turns: [brainReply('Email info@bona-real-estate.com or visit bona-real-estate.com for more details.')] });
  await ask(h, 'Hi');
  const out = h.sent()[0];
  assert.match(out, /info@bona-real-estate\.com/, out);
  assert.equal((out.match(/bona-real-estate\.com/g) ?? []).length, 1, out);
});

test('T12 r19 (Codex P1-2): an off-site bare link with any TLD and a path is stripped', async () => {
  const h = bh({ turns: [brainReply('Hello! How can I help?'), brainReply('See example.finance/contact for financing details. We can also help.')] });
  await ask(h, 'Hi');
  h.tick(60_000);
  await ask(h, 'financing?');
  assert.doesNotMatch(h.sent()[1], /example\.finance/);
  assert.match(h.sent()[1], /We can also help\./);
});

/* ======================================================================================
 * PR-B3 r20 (Claude N12, Codex P1): a 2-letter last label is decided the same way with or without a path or port
 * (the curated list; or 3+ labels; or an all-lowercase host whose label before it has 4+ characters); the path rule
 * (any TLD) is for 3-24-letter labels only.
 * ====================================================================================== */

test('T12 r20: linksIn — the slash and colon strings of links-probe-r20 stay text; lender.co, example.co/path, homes.us are links', () => {
  const text = ['3.5/4 bedrooms', 'sq.m/price', 'Sun.Mo/Tue', 'B08.19/A', 'ref.no/123', 'sq.ft/month', 'SAR 120 per sq.ft/year', '1200 sq.ft/villa',
    'price/sq.ft', 'SAR 1,200/sq.ft', 'Tel.no/fax', 'No.of/rooms', 'Ph.D/MBA', 'a.m./p.m.', 'e.g./i.e.', '4.5/5 rating', 'AED/SAR', 'Sat.Su/Mo',
    'Mon.Tu/We 10:00', 'Dr.Al/Harbi', 'unit no.12/B', 'Blk.A/12', 'approx.5/7 km', 'Tue/Wed', 'ref.no:12', 'sq.ft:1200', 'Sun.Mo:10', 'time 10.30/11.00',
    // and the r19 set
    'Dr.Al Harbi will meet you', 'vs.us', 'Inc.co', 'Sun.Mo', 'ok.so what next', 'Qty.ok', 'Tel.no 0126', 'ref.no BONA-001', '1200 sq.ft villa'];
  for (const t of text) assert.deepEqual(linksIn(t), [], t);
  for (const t of ['lender.co', 'visit lender.co for details', 'example.co/path', 'homes.us', 'example.finance/contact', 'bona-real-estate.com.au/x',
    'maps.bona-real-estate.com/abc', 'example.sa/villas/1', 'store.shop', 'example.estate', 'www.x.y', 'bit.ly/abc', 'WWW.EXAMPLE.COM',
    'example.com:8080/a', 'Al-Rawdah.in/north', 'go.to', 'x.com.au', 'example.co.uk']) {
    assert.equal(linksIn(t).length, 1, t);
  }
});

test('T12 r20 (Claude N12, T1): a later reply with an abbreviation and a slash or colon arrives untouched; an off-site link still goes', async () => {
  for (const text of ['The villa is 1,200 sq.ft with a private pool.', 'Plot ref.no BONA-001 is in Obhur; Dr.Al Harbi will show it.',
    'Viewing slots: Sun.Mo 10:00 or Tue 14:00.', 'The rent is quoted per sq.ft/year and paid yearly, with maintenance included.',
    'Viewings Sun.Mo/Tue at 10:00.', 'Plot ref.no/123 in Obhur.']) {
    const h = bh({ turns: [brainReply('Hello! How can I help?'), brainReply(text)] });
    await ask(h, 'hi');
    h.tick(60_000);
    await ask(h, 'tell me more');
    assert.equal(h.sent()[1], text);
  }
  const h = bh({ turns: [brainReply('Hello! How can I help?'), brainReply('Visit example.finance/contact for loans.')] });
  await ask(h, 'hi');
  h.tick(60_000);
  await ask(h, 'loans?');
  assert.doesNotMatch(h.sent()[1], /example\.finance/);
});

test('T12 r20 (Codex P1): a bare lender.co on a first reply is stripped', async () => {
  const h = bh({ turns: [brainReply('For a mortgage you can visit lender.co for details. We are happy to help.')] });
  await ask(h, 'Hi');
  assert.doesNotMatch(h.sent()[0], /lender\.co/);
  assert.match(h.sent()[0], /We are happy to help\./);
});

/* ======================================================================================
 * PR-B3 r21 (Codex P1, the last matcher change): with a path or port, a 2-letter last label is a link in any case
 * unless the first label is a known abbreviation.
 * ====================================================================================== */

test('T12 r21: linksIn — with a path or port, Lender.co/apply and Finn.no/home are links; abbreviations stay text', () => {
  for (const t of ['visit Lender.co/apply for details', 'Finn.no/home', 'Example.CO/path', 'Homes.us:8080/x']) assert.equal(linksIn(t).length, 1, t);
  for (const t of ['Sun.Mo/Tue', 'ref.no/123', 'sq.ft/year', 'Ph.D/MBA', 'Tel.no/fax', 'No.of/rooms', 'Dr.Al/Harbi', 'Sat.Su/Mo', 'Mon.Tu/We 10:00',
    'ref.no:12', 'sq.ft:1200', 'Sun.Mo:10', 'Plot.no/5', 'Apt.no/3', 'Unit.no/4', 'Plot.no 5', 'Inc.co', 'Qty.ok/2']) {
    assert.deepEqual(linksIn(t), [], t);
  }
});

test('T12 r21 (Codex P1): "visit Lender.co/apply for details" on a first reply is stripped', async () => {
  const h = bh({ turns: [brainReply('For a mortgage, visit Lender.co/apply for details. We are happy to help.')] });
  await ask(h, 'Hi');
  assert.doesNotMatch(h.sent()[0], /Lender\.co/i);
  assert.match(h.sent()[0], /We are happy to help\./);
});

/* ======================================================================================
 * PR-B3 r22 (Codex P1, Claude P3): a turn whose route flips while it runs (#dana brain on / off) sends nothing and
 * re-wakes the chat on the new route; an abbreviation's first label keeps a 3-24-letter "x.word/…" text too.
 * ====================================================================================== */

test('T12 r22 1: legacy → brain while Retell answers: no Retell text, the re-wake answers through the brain', async () => {
  let h;
  h = bh({ auto: false, turns: [brainReply('From the brain.')], retellAnswer: () => { h.team.setSetting('dana_brain', '1'); return defaultAnswer(); } });
  await ask(h, 'hello');
  await h.dana.flush();
  assert.equal(h.retell.completions.length, 1, 'the Retell turn was made');
  assert.ok(!h.sent().some((t) => /Which district/.test(t)), 'its reply never goes');
  assert.equal(h.brain.calls.length, 1);
  assert.equal(h.sent().length, 1);
  assert.ok(h.sent()[0].endsWith('From the brain.'));
});

test('T12 r22 1: brain → legacy while the brain answers: no brain text, the re-wake answers through Retell', async () => {
  let h;
  h = bh({ auto: false, brainOn: true, turns: [async () => { h.team.setSetting('dana_brain', '0'); return brainReply('From the brain.'); }] });
  await ask(h, 'hello');
  await h.dana.flush();
  assert.equal(h.brain.calls.length, 1, 'the brain turn was made');
  assert.ok(!h.sent().some((t) => /From the brain/.test(t)), 'its reply never goes');
  assert.equal(h.retell.completions.length, 1);
  assert.equal(h.sent().length, 1);
  assert.ok(h.sent()[0].endsWith('Of course. Which district do you prefer?'));
});

test('T12 r22 2: an abbreviation first label keeps "x.word/…" text; real links stay links', () => {
  for (const t of ['Sun.Thu/9:00-17:00', 'Al.Rawdah/north', 'St.Andalus/5', 'Ref.BONA/001', 'Mon.Fri/9-5']) assert.deepEqual(linksIn(t), [], t);
  for (const t of ['example.finance/contact', 'Lender.co/apply', 'st.com/x']) assert.equal(linksIn(t).length, 1, t);
});

/* ======================================================================================
 * PR-B3 r23 (Codex P1, Claude N13, P3): a route flip is checked at every point where the turn commits to an outcome
 * (the model's return, the send queue) and always re-queues the batch on the new route; a hand-over line the gate
 * refuses as not_brain goes the legacy way.
 * ====================================================================================== */

const retellAsksPerson = () => ({ messages: [{ role: 'tool_call_invocation', name: 'request_human', arguments: JSON.stringify({ kind: 'person' }) }, { role: 'agent', content: 'The team will reply shortly.' }] });

test('T12 r23 1 (Codex P1): the switch flips during a Retell request_human completion: no hand-over at all, the re-wake answers through the brain', async () => {
  let h;
  h = bh({ auto: false, turns: [brainReply('From the brain.')], retellAnswer: () => { h.team.setSetting('dana_brain', '1'); return retellAsksPerson(); } });
  await ask(h, 'a person please');
  await h.dana.flush();
  assert.equal(h.retell.completions.length, 1);
  assert.ok(!h.sent().some((t) => t.endsWith(HANDOVER.en) || /team will reply/.test(t)), h.sent().join(' | '));
  assert.equal(h.lead().needs_human, 0, 'nothing written for the old route');
  assert.equal(h.s.db.prepare("SELECT COUNT(*) AS n FROM lead_tasks WHERE lead_id = ?").get(LEAD).n, 0, 'no task');
  assert.equal(h.pushed.length, 0, 'no alert');
  assert.equal(h.brain.calls.length, 1);
  assert.ok(h.sent().at(-1).endsWith('From the brain.'));
});

test('T12 r23 1 (U4): brain → legacy while the brain asks for a person: no brain hand-over, the re-wake answers through Retell', async () => {
  let h;
  h = bh({ auto: false, brainOn: true, turns: [async () => { h.team.setSetting('dana_brain', '0'); return brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] }); }] });
  await ask(h, 'hello');
  await h.dana.flush();
  assert.equal(h.lead().needs_human, 0);
  assert.equal(h.retell.completions.length, 1);
  assert.equal(h.sent().length, 1);
  assert.ok(h.sent()[0].endsWith('Of course. Which district do you prefer?'));
});

test('T12 r23 2 (Claude N13, U9): dana_brain off while the reply waits in the send queue: Retell answers the batch on the re-wake', async () => {
  let h;
  let flipped = false;
  const pacing = { ...immediate, fifo: (fn) => { if (!flipped) { flipped = true; h.team.setSetting('dana_brain', '0'); } return fn(() => {}); } };
  h = bh({ auto: false, brainOn: true, pacing, turns: [brainReply('From the brain.')] });
  await ask(h, 'hello');
  await h.dana.flush();
  assert.ok(!h.sent().some((t) => /From the brain/.test(t)));
  assert.equal(h.retell.completions.length, 1, 'the batch is answered on the new route');
  assert.ok(h.sent().at(-1).endsWith('Of course. Which district do you prefer?'));
  assert.ok(h.logs.some((l) => l.evt === 'dana.route_changed'));
});

test('T12 r23 2 (Claude N13, U10): auto mode off while the reply waits in the send queue: Retell answers on the re-wake', async () => {
  let h;
  let flipped = false;
  const pacing = { ...immediate, fifo: (fn) => { if (!flipped) { flipped = true; h.ownerTest.setAuto(LEAD, false); } return fn(() => {}); } };
  h = bh({ auto: true, pacing, turns: [brainReply('From the brain.')] });
  await ask(h, 'hello');
  await h.dana.flush();
  assert.ok(!h.sent().some((t) => /From the brain/.test(t)));
  assert.equal(h.retell.completions.length, 1);
  assert.ok(h.sent().at(-1).endsWith('Of course. Which district do you prefer?'));
});

test('T12 r23 3 (P3): a hand-over line decided on the brain route that the queue refuses as not_brain goes the legacy way', async () => {
  let h;
  let flipped = false;
  const pacing = { ...immediate, fifo: (fn) => { if (!flipped) { flipped = true; h.team.setSetting('dana_brain', '0'); } return fn(() => {}); } };
  h = bh({ auto: false, brainOn: true, pacing, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })] });
  await ask(h, 'a person please');
  await h.dana.flush();
  assert.equal(h.lead().needs_human, 1);
  assert.equal(h.sent().length, 1, h.sent().join(' | '));
  assert.ok(h.sent()[0].endsWith(HANDOVER.en), 'the client still gets the line');
  assert.equal(h.retell.completions.length, 0, 'the hand-over is open: no Retell answer');
});

/* ======================================================================================
 * PR-B3 r24 (Codex P1s, Claude P3s): ONE commit point re-checks the route and the chat's own checks right before a
 * turn writes state or sends (hand-over state, its line, every send, the legacy fallback).
 * ====================================================================================== */

test('T12 r24 1 (Codex P1-1): dana_brain flips during the hand-over\'s backfill for a Retell request_human: nothing written, the brain answers', async () => {
  let h;
  let flipped = false;
  const backfill = { refresh: async () => { if (!flipped) { flipped = true; h.team.setSetting('dana_brain', '1'); } } };
  h = bh({ auto: false, backfill, turns: [brainReply('From the brain.')], retellAnswer: () => retellAsksPerson() });
  await ask(h, 'a person please');
  await h.dana.flush();
  assert.equal(flipped, true);
  assert.equal(h.lead().needs_human, 0, 'no needs_human');
  assert.equal(h.s.db.prepare('SELECT COUNT(*) AS n FROM lead_tasks WHERE lead_id = ?').get(LEAD).n, 0, 'no task');
  assert.equal(h.pushed.length, 0, 'no alert');
  assert.ok(!h.sent().some((t) => t.endsWith(HANDOVER.en)), 'no line');
  assert.equal(h.brain.calls.length, 1);
  assert.ok(h.sent().at(-1).endsWith('From the brain.'));
});

for (const [name, during] of [
  ['a staff reply', (h) => h.staff('Hi Khalid, I am handling this.')],
  ['dana_off for the chat', (h) => h.s.updateLead(LEAD, { dana_off: 1 })],
  ['Dana switched off', (h) => h.team.setSetting('dana_enabled', '0')],
]) {
  test(`T12 r24 2 (Codex P1-2, U14): ${name} and a route flip in the same queue wait: no hand-over line at all`, async () => {
    let h;
    let flipped = false;
    const pacing = { ...immediate, fifo: (fn) => { if (!flipped) { flipped = true; h.tick(5000); during(h); h.team.setSetting('dana_brain', '0'); } return fn(() => {}); } };
    h = bh({ auto: false, brainOn: true, pacing, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })] });
    await ask(h, 'hello');
    await h.dana.flush();
    assert.equal(h.sent().length, 0, h.sent().join(' | '));
  });
}

test('T12 r24 3 (Claude P3-b, U18): a not_brain refusal from one transient read always re-queues: the batch is answered', async () => {
  let h;
  let throwNext = 0;
  let armed = true;
  const pacing = { ...immediate, fifo: (fn) => { if (armed) { armed = false; throwNext = 1; } return fn(() => {}); } };
  h = bh({ auto: true, pacing, turns: [brainReply('First try.'), brainReply('Second try.')] });
  const orig = h.ownerTest.autoMode;
  h.ownerTest.autoMode = (l) => { if (throwNext) { throwNext = 0; throw new Error('transient'); } return orig(l); };
  await ask(h, 'hello');
  await h.dana.flush();
  assert.ok(h.sent().at(-1)?.endsWith('Second try.'), JSON.stringify(h.sent()));
  assert.equal(h.sent().length, 1);
});

/* ======================================================================================
 * PR-B3 r25 (Claude N14, Codex P1s): a hand-over that RECORDS what already happened (send_failed, booking_*) is
 * never dropped by the commit point; a route_changed from any sub-step ends the run; a queued fixed line past its
 * 2-h mark is `missed`, the legacy fallback included.
 * ====================================================================================== */

const handoffTasks = (h, id = LEAD) => h.s.db.prepare("SELECT reason FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff'").all(id).map((t) => t.reason);

test('T12 r25 1 (Claude N14, U25b): an outage of definite 4xx on three brain chats trips the breaker on the third, and every chat is handed over', async () => {
  const h = bh({ auto: false, brainOn: true, evo: () => ({ status: 400, body: { error: 'bad' } }), turns: [brainReply('A answer.'), brainReply('B answer.'), brainReply('C answer.')] });
  const ids = [LEAD, 'LEAD-20260930-0000eeee', 'LEAD-20260930-0000ffff'];
  ids.slice(1).forEach((id, i) => h.s.insertLead({ lead_id: id, created: h.now() - DAY, updated: h.now() - DAY, phone_e164: `9665000000${51 + i}`, wa_jid: `9665000000${51 + i}@s.whatsapp.net`,
    name: `C${i}`, channel: 'whatsapp', match_method: 'ref', stage: 'new', stage_ts: h.now() - DAY, inbox_state: 'in', inbox_since: h.now() - DAY }));
  const out = [];
  for (const id of ids) {
    h.tick(10_000);
    h.inbox.upsertMessage({ key_id: `K-${id}`, lead_id: id, jid: h.s.getLead(id).wa_jid, direction: 'in', sender_kind: 'client', text: 'hello', ts: h.now() });
    out.push(await h.dana.answer(id, { ts: h.now() }));
    await h.dana.flush();
  }
  assert.equal(h.team.getSetting('dana_enabled'), '0', 'the breaker tripped');
  for (const id of ids) {
    assert.equal(h.s.getLead(id).needs_human, 1, `${id} flagged`);
    assert.deepEqual(handoffTasks(h, id), ['send_failed'], `${id} task`);
  }
  assert.deepEqual(out.map((o) => o.handover), ['send_failed', 'send_failed', 'send_failed']);
  assert.equal(h.pushed.length, 3);
});

test('T12 r25 1 (Claude N14, U26): Dana turned off while a brain send fails: the chat is still handed over', async () => {
  let h;
  h = bh({ auto: false, brainOn: true, evo: () => { h.team.setSetting('dana_enabled', '0', { by: 'USR-owner' }); return { status: 400, body: {} }; }, turns: [brainReply('A answer.')] });
  const r = await ask(h, 'hello');
  await h.dana.flush();
  assert.equal(r.handover, 'send_failed');
  assert.equal(h.lead().needs_human, 1);
  assert.deepEqual(handoffTasks(h), ['send_failed']);
  assert.equal(h.pushed.length, 1);
});

test('T12 r25 1 (Claude N14, U12): auto mode off during the commit hook that made a booking: needs_human and a task follow', async () => {
  let h;
  let hooked = false;
  h = bh({ auto: true, commit: {
    afterPreSend: async () => { if (!hooked) { hooked = true; h.ownerTest.setAuto(LEAD, false); } return { bubbles: [{ kind: 'text', text: 'Booked for Sunday 10:00.', bookingId: 'BK-1' }], booking: { id: 'BK-1' } }; },
    afterSend: async (o) => (o.accepted ? {} : { handover: { kind: 'booking_unconfirmed' } }),
  }, turns: [brainReply('Booked for Sunday 10:00.')] });
  await ask(h, 'book Sunday 10');
  await h.dana.flush();
  assert.equal(h.lead().needs_human, 1);
  assert.deepEqual(handoffTasks(h), ['booking_unconfirmed']);
  assert.equal(h.lead().dana_hold_reason, 'booking_unconfirmed');
});

test('T12 r25 1 (Claude N14, U12b): a staff reply while the booking confirmation waits in the queue: needs_human and a task follow', async () => {
  let h;
  let armed = true;
  const pacing = { ...immediate, fifo: (fn) => { if (armed) { armed = false; h.tick(2000); h.staff('I will confirm your booking myself.'); } return fn(() => {}); } };
  h = bh({ auto: true, pacing, commit: {
    afterPreSend: async () => ({ bubbles: [{ kind: 'text', text: 'Booked for Sunday 10:00.', bookingId: 'BK-1' }], booking: { id: 'BK-1' } }),
    afterSend: async (o) => (o.accepted ? { told: true } : { handover: { kind: 'booking_unconfirmed' } }),
  }, turns: [brainReply('Booked for Sunday 10:00.')] });
  await ask(h, 'book Sunday 10');
  await h.dana.flush();
  assert.equal(h.sent().length, 0);
  assert.equal(h.lead().needs_human, 1);
  assert.deepEqual(handoffTasks(h), ['booking_unconfirmed']);
});

test('T12 r25 2 (Codex P1-1): auto mode off during the expired set\'s backfill: no OpenAI call, Retell answers on the re-run', async () => {
  let h;
  let armed = true;
  const backfill = { refresh: async () => { if (armed) { armed = false; h.ownerTest.setAuto(LEAD, false); } } };
  h = bh({ auto: true, backfill, turns: [brainReply('never')] });
  h.client('an old question', { ts: T_IN - 3 * HOUR });
  const q = h.client('is the villa available?', { ts: T_IN - 60_000 });
  await h.dana.answer(LEAD, { ts: q });
  await h.dana.flush();
  assert.equal(h.brain.calls.length, 0, 'no OpenAI call on the old route');
  assert.equal(h.retell.completions.length, 1, 'Retell answers on the re-run');
  assert.ok(h.sent().at(-1).endsWith('Of course. Which district do you prefer?'));
});

test('T12 r25 3 (Codex P1-2): a brain hand-over queued at 1h59m50s, the route flips while it waits past 2 h: no legacy line, the task reads missed', async () => {
  let h;
  let armed = true;
  const pacing = { ...immediate, fifo: (fn) => { if (armed) { armed = false; h.tick(20_000); h.team.setSetting('dana_brain', '0'); } return fn(() => {}); } };
  h = bh({ auto: false, brainOn: true, pacing, link: { identityOk: () => true, linkStable: () => true },
    turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'person' } }] })] });
  h.client('a person please', { ts: T_IN - 2 * HOUR + 10_000 });
  const r = await h.dana.answer(LEAD, { ts: T_IN - 2 * HOUR + 10_000 });
  await h.dana.flush();
  assert.equal(h.sent().length, 0, h.sent().join(' | '));
  assert.equal(r.handover, 'missed');
  assert.deepEqual(handoffTasks(h), ['missed']);
});

/* ======================================================================================
 * PR-B3 r26 (Codex P1s, Claude P3): the route and eligibility right before every model call; a RECORDED hand-over
 * keeps its reason past 2 h; the legacy fallback's 2-h mark binds a closing line too.
 * ====================================================================================== */

test('T12 r26 1 (Codex P1-1): auto mode off while the missed notifier runs (dana_brain off): no OpenAI call; the re-run leaves it to the person', async () => {
  let h;
  let armed = true;
  const notifyHandoff = async () => { if (armed) { armed = false; h.ownerTest.setAuto(LEAD, false); } };
  h = bh({ auto: true, notifyHandoff, turns: [brainReply('never')] });
  h.client('an old question', { ts: T_IN - 3 * HOUR });
  const q = h.client('is the villa available?', { ts: T_IN - 60_000 });
  const r = await h.dana.answer(LEAD, { ts: q });
  await h.dana.flush();
  assert.equal(armed, false, 'the notifier ran');
  assert.equal(h.brain.calls.length, 0, 'no OpenAI call on the old route');
  assert.deepEqual(r, { skipped: 'route_changed' });
  assert.ok(h.logs.some((l) => l.evt === 'dana.route_changed'));
  // The missed record stands; on the legacy route an open hand-over is the person's (main's rule): no Retell either.
  assert.equal(h.lead().needs_human, 1);
  assert.deepEqual(handoffTasks(h), ['missed']);
  assert.equal(h.retell.completions.length, 0);
  assert.equal(h.sent().length, 0);
});

test('T12 r26 2 (Codex P1-2): a brain reply sent just before 2 h fails with a 4xx after 2 h while the route flips: needs_human and a send_failed task', async () => {
  let h;
  h = bh({ auto: false, brainOn: true, link: { identityOk: () => true, linkStable: () => true },
    evo: () => { h.tick(20_000); h.team.setSetting('dana_brain', '0'); return { status: 400, body: {} }; }, turns: [brainReply('Yes, it is available.')] });
  h.client('is it available?', { ts: T_IN - 2 * HOUR + 10_000 });
  const r = await h.dana.answer(LEAD, { ts: T_IN - 2 * HOUR + 10_000 });
  await h.dana.flush();
  assert.equal(r.handover, 'send_failed');
  assert.equal(h.lead().needs_human, 1);
  assert.deepEqual(handoffTasks(h), ['send_failed']);
});

test('T12 r26 3 (Claude P3, U28): a stop request 3 h old: no closing line past 2 h, with or without a flip in the queue; the stop recorded', async () => {
  for (const flip of [false, true]) {
    let h;
    let armed = flip;
    const pacing = { ...immediate, fifo: (fn) => { if (armed) { armed = false; h.team.setSetting('dana_brain', '0'); } return fn(() => {}); } };
    h = bh({ auto: false, brainOn: true, pacing, turns: [] });
    const ts = h.client('stop messaging me', { ts: h.now() - 3 * HOUR });
    await h.dana.answer(LEAD, { ts });
    await h.dana.flush();
    assert.equal(h.sent().length, 0, `flip=${flip}: ${h.sent().join(' | ')}`);
    assert.equal(h.lead().dana_off, 1, `flip=${flip}: the stop recorded`);
  }
});

/* ======================================================================================
 * PR-B3 r27 (Codex P1s, Claude P3): the route before every Retell request; the mode (auto or not) is part of the
 * route; the pre-model check sits right after the expired block, and refusedRun checks before its cap hold.
 * ====================================================================================== */

test('T12 r27 1 (Codex P1-1): #dana brain on while Retell createChat is in flight: no completion with client text, the brain answers on the re-run', async () => {
  const h = bh({ auto: false, turns: [brainReply('From the brain.')] });
  const create = h.retell.createChat;
  h.retell.createChat = async function (body) { h.team.setSetting('dana_brain', '1'); return create.call(this, body); };
  await ask(h, 'hello');
  await h.dana.flush();
  assert.equal(h.retell.completions.length, 0, 'nothing with client text reached Retell');
  assert.equal(h.brain.calls.length, 1);
  assert.equal(h.sent().length, 1);
  assert.ok(h.sent()[0].endsWith('From the brain.'));
});

test('T12 r27 2 (Codex P1-2): an auto chat (dana_brain 1) leaves auto mode while the brain runs, then quota: no outage line, no brain_out hold, re-queued non-auto', async () => {
  let h;
  h = bh({ auto: true, brainOn: true, turns: [async () => { h.ownerTest.setAuto(LEAD, false); return brainError('quota'); }, brainReply('Hello from the brain.')] });
  await ask(h, 'hello');
  await h.dana.flush();
  assert.equal(h.s.db.prepare("SELECT COUNT(*) AS n FROM wa_outbox WHERE error LIKE 'outage_line%'").get().n, 0, 'no outage line');
  assert.notEqual(h.lead().dana_hold_reason, 'brain_out');
  assert.equal(h.brain.calls.length, 2, 're-run on the non-auto brain route');
  assert.equal(h.brain.calls[1].autoMode, false);
  assert.ok(h.sent().at(-1).endsWith('Hello from the brain.'));
});

test('T12 r27 3 (Claude P3, U34): auto mode off during the missed notifier and the sender day full: no brain-route hold lands on the legacy chat', async () => {
  let h;
  let n = 0;
  h = bh({ auto: true, notifyHandoff: async () => { n += 1; if (n === 1) { h.ownerTest.setAuto(LEAD, false); h.sender.dayFull = () => true; } }, turns: [brainReply('never')] });
  h.client('an old question', { ts: T_IN - 3 * HOUR });
  const r = await ask(h, 'a new question');
  await h.dana.flush();
  assert.equal(n >= 1, true);
  assert.deepEqual(r, { skipped: 'route_changed' });
  assert.equal(h.lead().dana_hold_reason, null, 'no cap_chat rate hold');
  assert.equal(h.brain.calls.length, 0);
});

test('T12 r27 3: refusedRun re-checks after the missed notifier before its cap hold (a flip writes no cap_chat hold)', async () => {
  let h;
  let n = 0;
  h = bh({ auto: true, pacing: strictTier(), notifyHandoff: async () => { n += 1; if (n === 1) h.ownerTest.setAuto(LEAD, false); }, turns: [] });
  // The chat's own cap is full (a cap_chat refusal), with an expired message and a fresh one waiting.
  for (let i = 0; i < 20; i += 1) h.danaRow({ covers: T_IN - 5 * HOUR + i, created: T_IN - 50 * 60_000 + i * 1000 });
  h.client('an old question', { ts: T_IN - 3 * HOUR });
  const r = await ask(h, 'a new question');
  await h.dana.flush();
  assert.equal(n >= 1, true, 'the missed hand-over ran');
  assert.deepEqual(r, { skipped: 'route_changed' });
  assert.equal(h.lead().dana_hold_reason, null, 'no cap_chat hold');
});

/* ======================================================================================
 * PR-B3 r28 (Codex P1s, Claude P3): every hold write after an await goes through the commit point and uses the
 * REFRESHED eligibility; the Retell gates read main's freshness (no ts).
 * ====================================================================================== */

test('T12 r28 1 (Codex P1-1): the last daily turn goes elsewhere during the missed notifier: the refreshed cap_day hand-over and alert, not a cap_chat hold', async () => {
  let h;
  let n = 0;
  h = bh({ auto: true, pacing: strictTier(), notifyHandoff: async () => { n += 1; if (n === 1) fillDay(h, 40, T_IN - 30 * 60_000); }, turns: [] });
  for (let i = 0; i < 20; i += 1) h.danaRow({ covers: T_IN - 5 * HOUR + i, created: T_IN - 50 * 60_000 + i * 1000 });
  h.client('an old question', { ts: T_IN - 3 * HOUR });
  const r = await ask(h, 'a new question');
  await h.dana.flush();
  assert.equal(n >= 1, true, 'the missed notifier ran');
  assert.deepEqual(h.notes.of('handover').map((c) => c[2].kind), ['missed', 'cap_day']);
  assert.equal(h.lead().dana_hold_reason, 'cap_day', 'the day hold, not cap_chat');
  assert.equal(h.pushed.length, 2, 'the cap_day alert too');
  assert.equal(r.handover, 'cap_day');
});

test('T12 r28 2 (Codex P1-2): an auto chat at cap_day leaves auto mode during the hand-over notifier: escalation kept, no cap_day hold, the legacy route takes over', async () => {
  let h;
  let n = 0;
  h = bh({ auto: true, pacing: strictTier(), notifyHandoff: async () => { n += 1; if (n === 1) h.ownerTest.setAuto(LEAD, false); }, turns: [] });
  fillDay(h, 60, T_IN - 30 * 60_000);
  await ask(h, 'hello');
  await h.dana.flush();
  assert.equal(n >= 1, true);
  assert.equal(h.lead().needs_human, 1, 'the escalation is kept');
  assert.deepEqual(handoffTasks(h), ['cap_day']);
  assert.equal(h.lead().dana_hold_reason, null, 'no brain-route hold on the now-legacy chat');
  assert.ok(h.logs.some((l) => l.evt === 'dana.route_changed'));
  assert.ok(h.logs.some((l) => l.evt === 'dana.skipped' && l.reason === 'needs_human'), 'the legacy re-run ran (and leaves it to the person)');
});

test('T12 r28 3 (Claude P3, U38): a legacy message 29m55s old whose createChat takes 10 s is still answered (main\'s freshness)', async () => {
  const h = bh({ auto: false });
  const create = h.retell.createChat;
  h.retell.createChat = async function (body) { h.tick(10_000); return create.call(this, body); };
  const ts = h.client('hello', { ts: h.now() - (30 * 60_000 - 5000) });
  await h.dana.answer(LEAD, { ts });
  await h.dana.flush();
  assert.equal(h.retell.completions.length, 1);
  assert.equal(h.sent().length, 1);
});

test('T12 r28 (rule): a sender rate limit returned while the route flips writes no cap_chat hold on the now-legacy chat; Retell answers', async () => {
  let h;
  h = bh({ auto: false, brainOn: true, turns: [brainReply('From the brain.')] });
  const real = h.sender.sendTo.bind(h.sender);
  let first = true;
  h.sender.sendTo = async (o) => {
    if (first) {
      // As the real sender refuses (wa-send `refuse`): its row failed, the minute limit.
      first = false;
      h.team.setSetting('dana_brain', '0');
      h.inbox.updateOutbox(o.sendId, { status: 'failed', error: 'rate_limited' });
      return { ok: false, error: 'rate_limited', failure: 'local', limit: 'minute', sendId: o.sendId };
    }
    return real(o);
  };
  await ask(h, 'hello');
  await h.dana.flush();
  assert.notEqual(h.lead().dana_hold_reason, 'cap_chat');
  assert.equal(h.retell.completions.length, 1);
  assert.ok(h.sent().at(-1).endsWith('Of course. Which district do you prefer?'));
});

/* ======================================================================================
 * PR-B3 r29 (Claude U47, Codex P1): holds gate only the brain route (legacy never writes one; main has none), and a
 * chat that runs on legacy loses its brain-only timed hold (a person-wait hold with its flag stays).
 * ====================================================================================== */

test('T12 r29 1 (Claude U47): a cap_chat hold with 40 min left, then dana_brain off: Retell answers the next message at once', async () => {
  const h = bh({ auto: false, brainOn: true, lead: { dana_hold_reason: 'cap_chat', dana_hold_until: T_IN + 40 * 60_000 } });
  h.team.setSetting('dana_brain', '0');
  await ask(h, 'hello');
  await h.dana.flush();
  assert.equal(h.retell.completions.length, 1);
  assert.equal(h.sent().length, 1);
  assert.equal(h.lead().dana_hold_reason, null, 'the stale brain-only timed hold is cleared on the legacy run');
});

test('T12 r29 1 (Codex P1): a second counted failure while the chat leaves auto mode: the facts are kept; the send_failed hold never gates legacy', async () => {
  let h;
  let n = 0;
  // The second counted failure: #dana live off runs during the Evolution request, which returns a 4xx; later sends go.
  h = bh({ evo: (k) => { n += 1; if (n === 1) { h.ownerTest.setAuto(LEAD, false); return { status: 400, body: {} }; } return { status: 201, body: { key: { id: `K${k}` } } }; },
    turns: [brainReply('Yes, it is free.')] });
  h.client('hi', { ts: T_IN - HOUR });
  h.danaRow({ covers: T_IN - HOUR, created: T_IN - HOUR + 1000, status: 'failed', error: 'http_400' });
  await ask(h, 'is it free?');
  await h.dana.flush();
  assert.equal(h.lead().needs_human, 1, 'the escalation is a fact');
  assert.deepEqual(handoffTasks(h), ['send_failed']);
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().dana_hold_until], ['send_failed', null], 'the person-wait hold stays');
  // Now on legacy: the chat waits for the person because of needs_human (main's rule), not the hold.
  h.tick(60_000);
  assert.deepEqual(await ask(h, 'hello?'), { skipped: 'needs_human' });
  // A person clears the flag on the dashboard (no WhatsApp reply): legacy answers; the hold does not gate it.
  h.s.updateLead(LEAD, { needs_human: 0 });
  h.tick(60_000);
  await ask(h, 'anyone?');
  await h.dana.flush();
  assert.equal(h.retell.completions.length, 1);
});

/* ======================================================================================
 * PR-B3 r30 (Codex P1, Claude U48): the send gate's route check knows the mode; the run reads its route once and a
 * later read that disagrees is a flip (no hygiene, no lost owed line).
 * ====================================================================================== */

test('T12 r30 1 (Codex P1): #dana live off (dana_brain on) while an auto outage line waits in the queue: no outage line, no brain_out hold left', async () => {
  let h;
  let armed = true;
  const pacing = { ...immediate, fifo: (fn) => { if (armed) { armed = false; h.ownerTest.setAuto(LEAD, false); } return fn(() => {}); } };
  h = bh({ auto: true, brainOn: true, pacing, turns: [brainError('quota')] });
  await ask(h, 'hello');
  await h.dana.flush();
  assert.equal(armed, false, 'the outage line reached the queue');
  assert.equal(h.sent().length, 0, 'no outage line');
  assert.notEqual(h.lead().dana_hold_reason, 'brain_out', 'no auto-route hold gates the new route');
  assert.ok(h.logs.some((l) => l.evt === 'dana.route_changed'));
  // The non-auto brain re-run ran: the outage escalation (a fact) is open, so it is the person's, as on main.
  assert.ok(h.logs.some((l) => l.evt === 'dana.skipped' && l.reason === 'needs_human'));
});

for (const [name, hold, auto, expect] of [
  ['a cap_chat hold, non-auto brain', { dana_hold_reason: 'cap_chat', dana_hold_until: 40 * 60_000 }, false, { hold: 'cap_chat', sent: 0 }],
  ['a brain_out hold, auto', { dana_hold_reason: 'brain_out', dana_hold_until: 5 * 60_000 }, true, { hold: 'brain_out', sent: 0 }],
  ['a due owed_handover, auto, flagged', { dana_hold_reason: 'owed_handover', dana_hold_until: -1, needs_human: 1 }, true, { hold: null, sent: 1 }],
]) {
  test(`T12 r30 2 (Claude U48): the run's first route read fails closed once (${name}): no hygiene, no lost owed line`, async () => {
    const h = bh({ auto, brainOn: !auto, turns: [brainReply('Brain answered.')] });
    h.client('question');
    h.s.updateLead(LEAD, { ...hold, dana_hold_until: h.now() + hold.dana_hold_until });
    const origGet = h.team.getSetting.bind(h.team);
    const origAuto = h.ownerTest.autoMode;
    let fail = 1;
    h.team.getSetting = (k) => (k === 'dana_brain' && fail > 0 && !auto ? (fail -= 1, '0') : origGet(k));
    h.ownerTest.autoMode = (l) => (auto && fail > 0 ? (fail -= 1, false) : origAuto(l));
    await h.dana.answer(LEAD, { ts: h.now() });
    await h.dana.flush();
    assert.equal(h.brain.calls.length, 0, 'the brain never answers over the hold or the owed line');
    assert.equal(h.retell.completions.length, 0);
    assert.equal(h.lead().dana_hold_reason, expect.hold);
    assert.equal(h.sent().length, expect.sent);
  });
}

/* ---------- Bona Reach (PR 2): a chat Bona opened, once ---------- */

/** A reach chat: Bona's opener went (dana_introduced, its outbox row with origin reach and no covers_ts), the reach row sent. */
const REACH_LEAD = { inbox_via: 'reach', match_method: 'reach', dana_introduced: 1, name: null, interest: 'Buy: house' };
function reachChat(h, intent = 'buy') {
  h.s.db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, error, covers_ts, origin)
                  VALUES ('SND-reach-opener-0001', ?, ?, 'Hello, this is the AI assistant of Bona Real Estate.', NULL, 'dana', 'accepted', 'K-OPEN', ?, ?, NULL, NULL, 'reach')`)
    .run(LEAD, CLIENT_JID, T_IN - 3_600_000, T_IN - 3_600_000);
  h.s.db.prepare(`INSERT INTO reach_contacts (phone_e164, lead_id, intent, language, status, send_id, plan_day, created, updated)
                  VALUES (?, ?, ?, 'en', 'sent', 'SND-reach-opener-0001', '2026-11-29', 1, 1)`).run(CLIENT, LEAD, intent);
}

test('Reach: a reach chat is the assistant\'s on Bona\'s checked number (rule_off while it is not); the brain is told Bona wrote first, and the intent', async () => {
  const h = bh({ lead: REACH_LEAD, turns: [brainReply('Great. Are you still looking in Al Shati?')] });
  reachChat(h, 'invest');
  h.ownerTest.ownNumberOk = () => false;
  assert.deepEqual(h.dana.eligible(LEAD), { ok: false, reason: 'rule_off' });
  h.ownerTest.ownNumberOk = () => true;
  const r = await ask(h, 'Yes, still looking');
  assert.equal(r.answered, true);
  assert.deepEqual(h.brain.calls[0].turnContext, { firstReply: false, reach: { intent: 'investor' } });
  assert.deepEqual(h.sent(), ['Great. Are you still looking in Al Shati?'], 'no disclosure prefix: the opener said who she is');
  for (const [intent, word] of [['buy', 'buyer'], ['sell', 'seller'], ['rent', 'renter'], ['unknown', null]]) {
    const g = bh({ lead: REACH_LEAD, turns: [brainReply('ok')] });
    reachChat(g, intent);
    await ask(g, 'yes');
    assert.deepEqual(g.brain.calls[0].turnContext.reach ?? null, word ? { intent: word } : { intent: null }, intent);
  }
  // Any other chat: the turn context is as before.
  const plain = bh({ turns: [brainReply('ok')] });
  await ask(plain, 'hello');
  assert.deepEqual(plain.brain.calls[0].turnContext, { firstReply: true });
});

test('Reach: "not interested" or "wrong number" (request_human stop) or stop words in a reach chat close with the reach line; privacy keeps CLOSING; other chats as before', async () => {
  const m = bh({ lead: REACH_LEAD, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'stop', reason: 'not interested' } }] })] });
  reachChat(m);
  await ask(m, 'No thanks, not interested');
  assert.deepEqual(m.sent(), [REACH_CLOSING.en]);
  assert.equal(m.lead().dana_off, 1);
  assert.deepEqual(m.s.db.prepare("SELECT reason FROM lead_tasks WHERE kind = 'handoff'").all().map((t) => t.reason), ['stop']);
  // The reach matcher's whole-message opt-outs (PR 134 r3: in a reach chat the global list is not read, so «لا ترد عليّ»
  // is the model's to read there; see the r3 tests below).
  for (const [text, lang] of [['stop', 'en'], ['لا تراسلني مرة أخرى', 'ar']]) {
    const w = bh({ lead: REACH_LEAD, turns: [brainReply('never')] });
    reachChat(w);
    await ask(w, text);
    assert.equal(w.brain.calls.length, 0, text);
    assert.deepEqual(w.sent(), [REACH_CLOSING[lang]], text);
  }
  const p = bh({ lead: REACH_LEAD, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'privacy' } }] })] });
  reachChat(p);
  await ask(p, 'what do you keep about me?');
  assert.deepEqual(p.sent(), [CLOSING.en], 'a data request is the team\'s to answer');
  const other = bh({ lead: { dana_introduced: 1 }, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'stop' } }] })] });
  await ask(other, 'not interested');
  assert.deepEqual(other.sent(), [CLOSING.en]);
  for (const l of ['en', 'ar']) {
    assert.ok(FIXED_LINES.includes(REACH_CLOSING[l]), 'never counted as an answer');
    assert.ok(NOT_ANSWER_LINES.includes(REACH_CLOSING[l]));
  }
});

test('Reach: an opener that failed or went unsure never counts toward the assistant\'s breaker or a chat\'s send_failed hold', async () => {
  const h = bh({ turns: [brainReply('a')], evo: () => ({ status: 500 }) });
  // Two reach openers that went wrong in the last 30 min, on two other brain chats (as reach leaves them).
  for (const i of [1, 2]) {
    const id = `LEAD-RCH${i}`;
    h.s.insertLead({ lead_id: id, created: T_IN - DAY, updated: T_IN - DAY, phone_e164: `96650000070${i}`, wa_jid: `96650000070${i}@s.whatsapp.net`, channel: 'whatsapp', stage: 'new', inbox_state: 'in', inbox_via: 'reach' });
    h.ownerTest.setAuto(id, true);
    h.s.db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated, error, origin)
                    VALUES (?, ?, ?, 'x', NULL, 'dana', ?, ?, ?, ?, 'reach')`).run(`SND-reach-bad-000${i}`, id, `96650000070${i}@s.whatsapp.net`, i === 1 ? 'uncertain' : 'failed', T_IN - 60_000, T_IN - 60_000, i === 1 ? 'timeout' : 'http_500');
  }
  // A third failure, a real answer this time: one counted failure, not three.
  await ask(h, 'hi');
  assert.equal(h.team.getSetting('dana_enabled'), '1', 'the breaker counts the assistant\'s own sends only');
  assert.equal(h.lead().dana_hold_reason ?? null, null);
});

test('Reach (PR 134 r1): an explicit opt-out in a reach chat ("take me off your list", «رقم غلط») is stopped in code: no model call, REACH_CLOSING once; any other chat asks the model as before', async () => {
  // PR 134 r2: «لا تتصل» (don't call) is no longer an opt-out of messages; «لا تراسلني مرة ثانية» is.
  for (const [text, lang] of [['Please take me off your list', 'en'], ['رقم غلط', 'ar'], ['لا تراسلني مرة ثانية', 'ar']]) {
    const r = bh({ lead: REACH_LEAD, turns: [brainReply('never')] });
    reachChat(r);
    await ask(r, text);
    assert.equal(r.brain.calls.length, 0, text);
    assert.deepEqual(r.sent(), [REACH_CLOSING[lang]], text);
    assert.equal(r.lead().dana_off, 1, text);
    await ask(r, 'hello?');
    assert.equal(r.sent().length, 1, `${text}: the closing line once`);
  }
  const other = bh({ turns: [brainReply('Of course, I will note that.')] });
  await ask(other, 'Please take me off your list');
  assert.equal(other.brain.calls.length, 1, 'not a reach chat: the global list only, the model answers');
  // A question in a reach chat is never an opt-out: the model answers it (PR 134 r2).
  for (const text of ['لا ترسل لي أراضي، أبغى فيلا', 'لا تتصل الحين، أنا في الدوام', 'رقم غلط حق المكتب؟ عطني رقم المالك', 'توقف المشروع؟']) {
    const q = bh({ lead: REACH_LEAD, turns: [brainReply('Sure.')] });
    reachChat(q);
    await ask(q, text);
    assert.equal(q.brain.calls.length, 1, text);
    assert.equal(q.lead().dana_off, 0, text);
  }
});

test('Reach (PR 134 r1): openers never take the assistant\'s day turns: a full day of openers leaves every turn for clients', async () => {
  const h = bh({ pacing: strictTier(), turns: [brainReply('Of course.')], link: { identityOk: () => true, linkStable: () => true } });
  // 59 real turns and 10 openers today: the cap is 60, so the client's answer is the 60th turn.
  fillDay(h, 59, T_IN - HOUR);
  for (let i = 0; i < 10; i += 1) {
    h.s.db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated, origin)
                    VALUES (?, NULL, ?, 'opener', NULL, 'dana', 'accepted', ?, ?, 'reach')`).run(`SND-reach-op-${i}`, `9665000090${String(i).padStart(2, '0')}@s.whatsapp.net`, T_IN - 30 * 60_000, T_IN - 30 * 60_000);
  }
  assert.equal(h.inbox.countDanaTurns({ sinceTs: T_IN - DAY }), 59, 'openers are no turns');
  const r = await ask(h, 'hello');
  assert.equal(r.answered, true);
});

const fnCall200 = (name, args) => ({
  id: `resp_fc_${Math.random().toString(36).slice(2)}`, object: 'response', status: 'completed', error: null, incomplete_details: null,
  output: [{ id: 'fc_1', type: 'function_call', status: 'completed', call_id: 'call_1', name, arguments: JSON.stringify(args) }],
  usage: { input_tokens: 10, output_tokens: 5 },
});

test('Reach (PR 134 r1): the real brain answering request_human(stop) and then nothing ends a reach chat: the stop is recorded and REACH_CLOSING goes once; another chat is as before', async () => {
  const seq = () => [fnCall200('request_human', { kind: 'stop', reason: 'not interested' }), reply200('')];
  const { brain, bodies } = realBrain([...seq(), ...seq()]);
  const h = bh({ brain, lead: REACH_LEAD });
  reachChat(h);
  await ask(h, 'No thanks');
  assert.equal(bodies.length, 2, 'one tool round and its answer, no backup restart');
  assert.deepEqual(h.sent(), [REACH_CLOSING.en]);
  assert.equal(h.lead().dana_off, 1);
  assert.deepEqual(h.s.db.prepare("SELECT reason FROM lead_tasks WHERE kind = 'handoff'").all().map((t) => t.reason), ['stop']);
  await ask(h, 'ok bye');
  assert.deepEqual(h.sent(), [REACH_CLOSING.en], 'once');
  // Any other chat (R3-BONA-API-2): the silence is ok too, stopChat records the stop; no reach closing line.
  const other = realBrain([...seq(), ...seq()]);
  const g = bh({ brain: other.brain, lead: { dana_introduced: 1 } });
  await ask(g, 'No thanks');
  assert.deepEqual(g.s.db.prepare("SELECT reason FROM lead_tasks WHERE kind = 'handoff'").all().map((t) => t.reason), ['stop']);
  assert.ok(!g.sent().includes(REACH_CLOSING.en));
});

test('Reach (PR 134 r1 fix, r2): her stop in a reach chat marks its reach row at once, whatever an older hand-over\'s reason: request_human stop (an opt-out) opted_out; a team member\'s switch-off writes nothing to it', async () => {
  const row = (h) => h.s.db.prepare('SELECT status FROM reach_contacts WHERE lead_id = ?').get(LEAD)?.status;
  const h = bh({ lead: REACH_LEAD, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'stop', reason: 'not interested' } }] })] });
  reachChat(h);
  // An older hand-over is open (a viewing question): ensureHandoff keeps its reason on the stop.
  ensureHandoff(h.s, { leadId: LEAD, source: 'dana', reason: 'person', now: T_IN - 60_000 });
  await ask(h, "Don't contact me again");
  assert.deepEqual(h.sent(), [REACH_CLOSING.en]);
  assert.equal(row(h), 'opted_out', 'kind stop is an opt-out (Codex r2 P0): reach pauses on it');
  // The code stop words go the same way (stopChat kind stop): opted_out.
  const w = bh({ lead: REACH_LEAD, turns: [brainReply('never')] });
  reachChat(w);
  await ask(w, 'Please take me off your list');
  assert.equal(row(w), 'opted_out');
  // Not a reach chat: no reach row is touched (there is none to touch), as before.
  const other = bh({ lead: { dana_introduced: 1 }, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'stop' } }] })] });
  other.s.db.prepare(`INSERT INTO reach_contacts (phone_e164, lead_id, intent, language, status, send_id, plan_day, created, updated)
                      VALUES ('966500000777', ?, 'buy', 'en', 'sent', 'SND-x', '2026-11-29', 1, 1)`).run(LEAD);
  await ask(other, 'not interested');
  assert.equal(row(other), 'sent', 'only a reach chat\'s own row, by inbox_via');
});

test('Reach (PR 134 r2): a polite no (request_human kind declined) in a reach chat is declined with REACH_CLOSING once; in any other chat kind declined is an ordinary hand-over', async () => {
  const row = (h) => h.s.db.prepare('SELECT status FROM reach_contacts WHERE lead_id = ?').get(LEAD)?.status;
  const h = bh({ lead: REACH_LEAD, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'declined', reason: 'not now' } }] })] });
  reachChat(h);
  await ask(h, 'ما أبغى حالياً، شكراً');
  assert.deepEqual(h.sent(), [REACH_CLOSING.ar]);
  assert.equal(h.lead().dana_off, 1);
  assert.equal(row(h), 'declined');
  assert.deepEqual(h.s.db.prepare("SELECT reason FROM lead_tasks WHERE kind = 'handoff'").all().map((t) => t.reason), ['declined']);
  await ask(h, 'مع السلامة');
  assert.equal(h.sent().length, 1, 'once');
  // The real brain: request_human(declined) and then nothing is the decline too.
  const seq = () => [fnCall200('request_human', { kind: 'declined', reason: 'not now' }), reply200('')];
  const real = realBrain([...seq(), ...seq()]);
  const r = bh({ brain: real.brain, lead: REACH_LEAD });
  reachChat(r);
  await ask(r, 'Not interested right now, thanks');
  assert.equal(real.bodies.length, 2);
  assert.deepEqual(r.sent(), [REACH_CLOSING.en]);
  assert.equal(row(r), 'declined');
  // Not a reach chat: a hand-over like any other (kind other), never a stop.
  const other = bh({ lead: { dana_introduced: 1 }, turns: [brainReply('The team will reply shortly.', { tools: [{ name: 'request_human', args: { kind: 'declined' } }] })] });
  await ask(other, 'not now');
  assert.equal(other.lead().dana_off, 0);
  assert.ok(!other.sent().includes(REACH_CLOSING.en) && !other.sent().includes(CLOSING.en));
});

test('requestKind (PR 134 r2): a stop in ANY request_human call of the turn is the turn\'s kind (as the brain reads it); then a data kind, then a decline, else the first', () => {
  const turn = (...kinds) => ({ toolCalls: kinds.map((kind) => ({ name: 'request_human', args: { kind } })) });
  assert.equal(requestKind(turn('person', 'stop')), 'stop');
  assert.equal(requestKind(turn('declined', 'stop')), 'stop');
  assert.equal(requestKind(turn('person', 'deletion')), 'deletion');
  assert.equal(requestKind(turn('viewing', 'declined')), 'declined');
  assert.equal(requestKind(turn('person', 'offer')), 'person');
  assert.equal(requestKind({ messages: [{ role: 'tool_call_invocation', name: 'request_human', arguments: '{"kind":"person"}' }, { role: 'tool_call_invocation', name: 'request_human', arguments: '{"kind":"stop"}' }] }), 'stop');
});

/* ---------------- PR 134 round 3 ---------------- */

const reachRow = (h) => h.s.db.prepare('SELECT status FROM reach_contacts WHERE lead_id = ?').get(LEAD)?.status;
const handoffReasons = (h) => h.s.db.prepare("SELECT reason, status FROM lead_tasks WHERE lead_id = ? AND kind = 'handoff' ORDER BY created").all(LEAD).map((t) => ({ ...t }));

test('Reach (PR 134 r3): privacy in a reach chat is a hand-over as in any chat (CLOSING, never REACH_CLOSING), the reach row untouched; only deletion is an opt-out (opted_out)', async () => {
  // The model's request_human(privacy), then silence.
  const p = bh({ lead: REACH_LEAD, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'privacy', reason: 'data' } }] })] });
  reachChat(p);
  await ask(p, 'What do you do with my details?');
  assert.deepEqual(p.sent(), [CLOSING.en]);
  assert.equal(reachRow(p), 'sent', 'no opt-out: reach pauses on nothing');
  // A privacy question in words is the model's to read in a reach chat (the global list is not read there).
  const q = bh({ lead: REACH_LEAD, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'privacy', reason: 'policy' } }] })] });
  reachChat(q);
  await ask(q, "What's your privacy policy?");
  assert.equal(q.brain.calls.length, 1);
  assert.equal(reachRow(q), 'sent');
  // The model's request_human(deletion): opted_out, CLOSING once (the team handles the data).
  const d = bh({ lead: REACH_LEAD, turns: [brainReply('', { tools: [{ name: 'request_human', args: { kind: 'deletion', reason: 'erase' } }] })] });
  reachChat(d);
  await ask(d, 'Can you erase everything you have on me?');
  assert.deepEqual(d.sent(), [CLOSING.en]);
  assert.equal(reachRow(d), 'opted_out');
  // A deletion phrase alone is stopped in code, with no model call.
  const w = bh({ lead: REACH_LEAD, turns: [brainReply('never')] });
  reachChat(w);
  await ask(w, 'delete my data');
  assert.equal(w.brain.calls.length, 0);
  assert.equal(reachRow(w), 'opted_out');
});

test('Reach (PR 134 r3): in a reach chat the code stop check is the reach matcher only: "stop messaging me about land" and «لا ترسل أراضي» go to the model; any other chat has the global list', async () => {
  const LAND = 'stop messaging me about land, I want a villa';
  for (const text of [LAND, 'Stop by the villa', 'لا ترسل أراضي', 'لا ترسل صور', 'wrong number of rooms?']) {
    const q = bh({ lead: REACH_LEAD, turns: [brainReply('Sure.')] });
    reachChat(q);
    await ask(q, text);
    assert.equal(q.brain.calls.length, 1, text);
    assert.deepEqual([q.lead().dana_off, reachRow(q)], [0, 'sent'], text);
  }
  const other = bh({ turns: [brainReply('never')] });
  await ask(other, LAND);
  assert.equal(other.brain.calls.length, 0, 'not a reach chat: the global list');
  assert.equal(other.lead().dana_off, 1);
});

test('Reach (PR 134 r3): an opt-out after "Let the AI answer again" upgrades a declined contact to opted_out, and the open hand-over\'s kind with it', async () => {
  const h = bh({
    lead: REACH_LEAD,
    turns: [
      brainReply('', { tools: [{ name: 'request_human', args: { kind: 'declined', reason: 'not now' } }] }),
      brainReply('', { tools: [{ name: 'request_human', args: { kind: 'stop', reason: 'opt out' } }] }),
    ],
  });
  reachChat(h);
  await ask(h, 'Not now, thanks');
  assert.equal(reachRow(h), 'declined');
  assert.deepEqual(handoffReasons(h), [{ reason: 'declined', status: 'open' }]);
  h.tick(60_000);
  answerAgain(h); // the dashboard button: the hand-over task stays open
  h.tick(60_000);
  await ask(h, 'Please never contact me again, I mean it');
  assert.equal(h.brain.calls.length, 2);
  assert.equal(h.lead().dana_off, 1);
  assert.equal(reachRow(h), 'opted_out', 'the later opt-out wins over the earlier decline');
  assert.deepEqual(handoffReasons(h), [{ reason: 'stop', status: 'open' }], 'the open hand-over says stop now');
  assert.equal(h.sent().at(-1), REACH_CLOSING.en);
});

test('PR 134 r3: in a chat Bona did not open, request_human(declined) and then silence is an ordinary hand-over (kind other, the hand-over line), never a stop', async () => {
  const seq = () => [fnCall200('request_human', { kind: 'declined', reason: 'no thanks' }), reply200('')];
  const real = realBrain([...seq(), ...seq()]);
  const h = bh({ brain: real.brain, lead: { dana_introduced: 1 } });
  await ask(h, 'No thanks');
  assert.equal(real.bodies.length, 2, 'no repair, no backup: the turn was ok');
  assert.equal(h.lead().dana_off, 0);
  assert.equal(h.lead().needs_human, 1);
  assert.equal(h.sent().length, 1);
  assert.ok(![CLOSING.en, REACH_CLOSING.en].includes(h.sent()[0]), 'the hand-over line, not a closing');
  assert.deepEqual(handoffReasons(h), [{ reason: 'request_human', status: 'open' }]);
});

test('an AI model with no price in the table: no OpenAI request, the outage line once, the chat handed to the team, the owner told the model problem (not the spend stop)', async () => {
  const { brain, bodies } = realBrain([reply200('never')], { env: { BONA_BRAIN_MODEL: 'gpt-unlisted-9', BONA_BRAIN_BACKUP_MODEL: 'gpt-unlisted-10' } });
  const h = bh({ brain });
  await ask(h, 'is it free?');
  assert.equal(bodies.length, 0, 'fails closed: nothing sent');
  assert.deepEqual(h.sent(), [`${disclosureFor(LEAD, 'en')}\n\n${HANDOVER.en}`], 'the holding line, once');
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().needs_human], ['brain_out', 1]);
  assert.deepEqual(h.notes.calls[0].slice(0, 3), ['alert', 'brain_out', { code: 'price' }]);
});

test('Part D fix round 1 (Codex LOW): the owner\'s $0 AI limit on a WhatsApp chat: no OpenAI request, the outage line once, the chat handed to the team', async () => {
  // The real brain, reading the owner's Team-page limit ($0 a day) from its store; nothing spent yet.
  const store = { getSetting: (k) => (k === 'brain_day_stop_usd' ? '0' : ''), setSetting: () => '' };
  const { brain, bodies } = realBrain([reply200('never')], { team: store });
  const h = bh({ brain });
  await ask(h, 'is it free?');
  assert.equal(bodies.length, 0, 'no OpenAI request at $0');
  assert.deepEqual(h.sent(), [`${disclosureFor(LEAD, 'en')}\n\n${HANDOVER.en}`], 'the holding line, once');
  assert.deepEqual([h.lead().dana_hold_reason, h.lead().needs_human], ['brain_out', 1]);
  assert.deepEqual(h.notes.calls.map((c) => [c[0], c[0] === 'alert' ? c[1] : c[2].kind]), [['alert', 'brain_out'], ['handover', 'brain']]);
  assert.deepEqual(h.notes.calls[0][2], { code: 'budget' });
  assert.deepEqual(brain.spendStop(), { which: 'day', own: true, usd: 0 }, 'the owner note can say it is his own limit');
});
