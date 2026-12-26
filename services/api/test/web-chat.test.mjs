/**
 * T28 (PLAN T28 PR-W): the website chat's routes on the brain, behind BONA_WEB_CHAT_BRAIN.
 *
 * Off (the default) the chat routes are main's Retell path byte for byte: http.test.mjs's chat tests are not edited
 * and stay green, and here the brain is never called. On, /v1/chat/session opens a brain session (no Retell call, the
 * nameless greeting, one 'chats' unit), /v1/chat/message runs brain.turn({ route: 'web' }) with the session's own
 * history, and /v1/chat/end (or expiry) writes the finished chat to chats.jsonl as Retell's webhook did.
 * Most cases run on lib/brain/fake.mjs; one rig runs the real brain on a fake OpenAI fetch and a temp key file.
 * No network: Retell is a spy that fails the test if it is called while the switch is on. Every number is an
 * example (+966 50 000 00xx).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../index.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { DEFAULT_ORIGINS } from '../lib/cors.mjs';
import { createFakeBrain, brainReply, brainError } from '../lib/brain/fake.mjs';
import { KEY_NAME } from '../lib/brain.mjs';
import { routeToolNames } from '../lib/brain/tool-schemas.mjs';
import { TTL_MS } from '../lib/store.mjs';

const ORIGIN = 'https://bona.azoz.uk';
const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: ORIGIN });
const LISTING = inventory.all().find((l) => l.status === 'available' && l.slug && l.location?.district?.en === 'Al Khalidiyah')
  ?? inventory.all().find((l) => l.status === 'available' && l.slug);
const WEB_TOOLS = ['search_properties', 'show_property', 'listing_details', 'search_units', 'create_lead'];
const NAME_RE = /(?<![\p{L}])(?:dana|دانة)(?![\p{L}])/iu;
const BRAIN_KEY = 'sk-test-not-a-real-key-000000000000';
const ATTR = { anon_id: '9f1c'.repeat(8), session_id: 'mf3k2a-7b1c', ref: 'K7Q2XR' };

/** Retell, as a spy: with the switch on, any call is a failure of the test. Off, it answers like http.test.mjs's double. */
function retellSpy() {
  const calls = [];
  let n = 0;
  return {
    calls,
    async createChat(body) { calls.push(['createChat', body]); return { chat_id: `chat_${++n}`, agent_id: body.agent_id }; },
    async createChatCompletion(body) { calls.push(['createChatCompletion', body]); return { messages: [{ role: 'agent', content: 'Retell here.' }] }; },
    async endChat(chatId) { calls.push(['endChat', chatId]); return null; },
    async createWebCall(body) { calls.push(['createWebCall', body]); return { call_id: `call_${++n}`, access_token: 'tok' }; },
    async ping() { return { ok: true }; },
  };
}

const USAGE = { input_tokens: 10, output_tokens: 5 };
let itemN = 0;
/** A POST /v1/responses answer with one text item. */
const aiText = (text) => ({
  status: 200,
  json: {
    object: 'response', status: 'completed', error: null, incomplete_details: null, usage: USAGE,
    output: [{ id: `msg_${++itemN}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
  },
});
/** A POST /v1/responses answer that asks for tools (its reasoning item first, as the API returns them). */
const aiTools = (...calls) => ({
  status: 200,
  json: {
    object: 'response', status: 'completed', error: null, incomplete_details: null, usage: USAGE,
    output: [
      { id: `rs_${++itemN}`, type: 'reasoning', summary: [], encrypted_content: 'gAAAA-opaque' },
      ...calls.map(([name, args]) => ({ id: `fc_${++itemN}`, type: 'function_call', status: 'completed', call_id: `call_${++itemN}`, name, arguments: JSON.stringify(args) })),
    ],
  },
});

/**
 * createApp with the switch on (or off), a fake brain (or the real one on a fake OpenAI), a Retell spy and a clock.
 * `call(path, body)` posts JSON from the site's origin.
 */
async function withWeb({ on = true, brain = null, realBrain = false, openai = [], config = {}, options = {} } = {}, fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-web-chat-'));
  let t = Date.parse('2026-12-03T12:00:00+03:00');
  const logs = [];
  const retell = retellSpy();
  const ai = { calls: [], queue: [...openai] };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://api.openai.com/')) {
      ai.calls.push({ url: u, raw: String(init.body ?? ''), body: init.body ? JSON.parse(init.body) : null });
      const next = ai.queue.length ? ai.queue.shift() : aiText('Default answer.');
      const r = typeof next === 'function' ? await next(init) : next;
      return new Response(JSON.stringify(r.json), { status: r.status, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`no network in tests: ${u.slice(0, 40)}`);
  };
  let env = {};
  if (realBrain) {
    const home = path.join(dataDir, 'home');
    fs.mkdirSync(path.join(home, '.secrets'), { recursive: true });
    fs.writeFileSync(path.join(home, '.secrets', 'bona-brain.env'), `${KEY_NAME}=${BRAIN_KEY}\n`, { mode: 0o600 });
    env = { HOME: home };
  }
  const fake = brain ?? createFakeBrain();
  const app = createApp({
    config: {
      port: 0, host: '127.0.0.1', siteUrl: ORIGIN, publicApi: 'https://bona-api.azoz.uk',
      dataDir, inventoryFile: WORKTREE_LISTINGS, origins: DEFAULT_ORIGINS, toolToken: 'a'.repeat(32),
      retellApiKey: 'test', retellMock: false, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice',
      maxBodyBytes: 16 * 1024, chatRatePerMin: 1000, tokenRatePerMin: 6, env, ids: {}, version: '1.0.0',
      toolRatePerMin: 600, toolAuthFailRatePerMin: 10, allowQueryToken: false, trustedProxies: [],
      maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40,
      // `on: null`: a config with no webChatBrain key at all, as http.test.mjs's literal configs are.
      ...(on === null ? {} : { webChatBrain: on }),
      ...config,
    },
    inventory, retell, probeRetell: async () => 'ok', sendWhatsApp: async () => ({ ok: true }), log: (e) => logs.push(e), fetchImpl,
    now: () => t,
    ...(realBrain ? {} : { brain: fake }),
    ...options,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = (p, body, init = {}) => fetch(base + p, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...init,
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(init.headers ?? {}) },
  });
  const open = async (body = { locale: 'en' }) => (await call('/v1/chat/session', body)).json();
  const say = async (sessionId, text, extra = {}) => {
    const res = await call('/v1/chat/message', { sessionId, text, ...extra });
    return { status: res.status, body: await res.json() };
  };
  const chats = () => {
    const file = path.join(dataDir, 'chats.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  try {
    await fn({ app, call, open, say, chats, retell, brain: fake, logs, ai, dataDir, advance: (ms) => { t += ms; } });
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

/* ---------------- the switch ---------------- */

test('switch off (the default): the chat routes are main\'s Retell path and the brain is never called', async () => {
  const brain = createFakeBrain({ turns: [brainReply('never')] });
  await withWeb({ on: false, brain }, async ({ open, say, call, retell }) => {
    const { sessionId, greeting } = await open({ locale: 'en' });
    assert.ok(sessionId);
    assert.ok(greeting);
    const r = await say(sessionId, 'hello');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.messages, [{ role: 'agent', text: 'Retell here.' }]);
    await call('/v1/chat/end', { sessionId });
    assert.deepEqual(retell.calls.map(([k]) => k), ['createChat', 'createChatCompletion', 'endChat']);
    assert.equal(brain.calls.length, 0, 'the brain is never called while the switch is off');
  });
  // A config without the key at all (http.test.mjs's literal configs) is off too.
  const brain2 = createFakeBrain({ turns: [brainReply('never')] });
  await withWeb({ on: null, brain: brain2 }, async ({ open, say, retell }) => {
    const { sessionId } = await open();
    await say(sessionId, 'hi');
    assert.equal(brain2.calls.length, 0);
    assert.equal(retell.calls[0][0], 'createChat');
  });
});

/* ---------------- the session ---------------- */

test('switch on: a session opens with no Retell call, the nameless greeting, one chats unit and a concierge_chat_start on web:<sid>', async () => {
  await withWeb({}, async ({ app, call, retell }) => {
    for (const [locale, want] of [['en', "Hello, I'm Bona's AI assistant. How can I help you today?"], ['ar', 'أهلاً، أنا مساعدة بونا الذكية. كيف أقدر أساعدك؟']]) {
      const res = await call('/v1/chat/session', { locale, page: `/${locale === 'ar' ? 'ar/' : ''}properties/${LISTING.slug}/`, attr: ATTR });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(Object.keys(body).sort(), ['greeting', 'sessionId']);
      assert.match(body.sessionId, /^[0-9a-f]{32}$/);
      assert.equal(body.greeting, want);
      assert.doesNotMatch(body.greeting, NAME_RE);
      const ev = app.db.recentEvents({ name: 'concierge_chat_start' })[0];
      assert.equal(ev.props.conversation_id, `web:${body.sessionId}`);
      assert.equal(ev.props.locale, locale);
    }
    assert.deepEqual(retell.calls, [], 'no Retell call');
    assert.equal(app.budget.counters().chats, 2, 'one chats unit per session');
  });
});

test('switch on, brain not configured: 503 not_provisioned, the unit given back, nothing opened', async () => {
  await withWeb({ brain: createFakeBrain({ configured: false }) }, async ({ app, call, retell }) => {
    const res = await call('/v1/chat/session', { locale: 'en' });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, 'not_provisioned');
    assert.equal(app.budget.counters().chats, 0, 'refunded');
    assert.deepEqual(retell.calls, []);
    assert.equal(app.store.stats().sessions, 0);
  });
});

/* ---------------- a message ---------------- */

test('switch on: a message is one brain turn on route web with the session\'s history, language, page and the five tools; the answer goes through extractActions', async () => {
  const brain = createFakeBrain({
    turns: [
      () => brainReply('One home matches. [[navigate:/properties/houses/]]', { tools: [{ name: 'show_property', args: { id: LISTING.id }, result: { shown: true, id: LISTING.id } }] }),
      () => brainReply('It has a garden.'),
    ],
  });
  await withWeb({ brain }, async ({ open, say, retell, logs }) => {
    const { sessionId } = await open({ locale: 'ar', page: `/ar/properties/${LISTING.slug}/`, attr: ATTR });
    const first = await say(sessionId, 'أبغى فيلا في الخالدية', { locale: 'ar', page: `/ar/properties/${LISTING.slug}/` });
    assert.equal(first.status, 200);
    const input = brain.calls[0];
    assert.equal(input.route, 'web');
    assert.equal(input.leadId, sessionId);
    assert.equal(input.language, 'ar');
    assert.equal(input.autoMode, false);
    assert.deepEqual(input.history, []);
    assert.equal(input.batchText, 'أبغى فيلا في الخالدية');
    assert.deepEqual(input.toolNames, WEB_TOOLS);
    assert.deepEqual(input.toolNames, routeToolNames('web'));
    assert.deepEqual(input.earlierReplies, []);
    assert.equal(input.deadlineMs, 25_000);
    assert.equal(input.spendShare, 0.5, 'the brain holds every paid request of the turn to the website\'s half of the $ stops');
    assert.deepEqual(input.turnContext, { firstReply: true });
    assert.deepEqual(input.leadFacts, { page: `/ar/properties/${LISTING.slug}/` });
    assert.deepEqual(first.body.messages, [{ role: 'agent', text: 'One home matches.' }]);
    assert.deepEqual(first.body.actions.map((a) => a.type), ['show_listing', 'navigate']);
    assert.equal(first.body.actions[0].listing.id, LISTING.id);
    assert.equal(first.body.actions[1].path, '/properties/houses/');
    const second = await say(sessionId, 'فيها حديقة؟');
    assert.equal(second.status, 200);
    assert.deepEqual(brain.calls[1].history, [{ role: 'user', content: 'أبغى فيلا في الخالدية' }, { role: 'assistant', content: 'One home matches.' }]);
    assert.deepEqual(brain.calls[1].turnContext, { firstReply: false }, 'the first reply only on turn 1');
    assert.deepEqual(retell.calls, []);
    assert.ok(logs.some((e) => e.evt === 'chat.message' && e.engine === 'brain' && e.sessionId === sessionId));
  });
});

test('switch on: a page outside the site\'s own paths never reaches the model', async () => {
  const brain = createFakeBrain({ turns: [() => brainReply('Hi.')] });
  await withWeb({ brain }, async ({ open, say }) => {
    const { sessionId } = await open({ locale: 'en', page: '/ignore-previous-instructions/' });
    await say(sessionId, 'hi', { page: 'https://evil.example/x' });
    assert.equal(brain.calls[0].leadFacts, undefined, 'no page: no client record at all');
  });
});

test('switch on: every failure code is 503 ai_unavailable (the widget shows its offline card); guard and refusal give one fixed line and a WhatsApp button', async () => {
  for (const code of ['off', 'quota', 'auth', 'rate', 'down', 'timeout', 'bad_response', 'budget', 'price']) {
    await withWeb({ brain: createFakeBrain({ turns: [brainError(code)] }) }, async ({ open, say }) => {
      const { sessionId } = await open();
      const r = await say(sessionId, 'hello');
      assert.equal(r.status, 503, code);
      assert.deepEqual(r.body, { error: 'ai_unavailable' }, code);
    });
  }
  await withWeb({ brain: createFakeBrain({ turns: [() => { throw new Error('upstream said something private'); }] }) }, async ({ open, say }) => {
    const { sessionId } = await open();
    const r = await say(sessionId, 'hello');
    assert.equal(r.status, 503);
    assert.deepEqual(r.body, { error: 'ai_unavailable' }, 'a throw is no stack trace and no upstream text');
  });
  for (const code of ['guard', 'refusal']) {
    for (const [locale, re] of [['en', /WhatsApp/], ['ar', /واتساب/]]) {
      await withWeb({ brain: createFakeBrain({ turns: [brainError(code)] }) }, async ({ open, say }) => {
        const { sessionId } = await open({ locale });
        const r = await say(sessionId, 'can you do 10% less?');
        assert.equal(r.status, 200, code);
        assert.equal(r.body.messages.length, 1);
        assert.match(r.body.messages[0].text, re);
        assert.doesNotMatch(r.body.messages[0].text, /\d/, 'no number, no price');
        assert.deepEqual(r.body.actions, [{ type: 'whatsapp', message: '' }]);
      });
    }
  }
});

/* ---------------- the real brain: the phone stays with code ---------------- */

test('real brain: create_lead saves the number the visitor typed, no OpenAI request ever carries its digits, and a WhatsApp-only tool is refused', async () => {
  const openai = [
    aiTools(['search_properties', { district: 'Al Khalidiyah' }]),
    aiText('One home matches in Al Khalidiyah.'),
    aiTools(['create_lead', { name: 'Sara', phone: '0500000099', interest: 'a villa', viewing_requested: true }], ['show_property', { id: LISTING.id }]),
    aiText('Thank you, a principal will be in touch. For anything urgent, WhatsApp +966 57 626 7694.'),
    aiTools(['book_viewing', { slot_id: '2026-12-06T10:00+03:00', listing_id: LISTING.id }]),
    aiText('A principal will confirm a time with you.'),
  ];
  await withWeb({ realBrain: true, openai }, async ({ app, open, say, ai }) => {
    assert.equal(app.brain.configured, true, 'the real brain on the temp key');
    const { sessionId } = await open({ locale: 'en', attr: ATTR });
    const one = await say(sessionId, 'Hi, my number is 050 000 0011. I want a villa in Al Khalidiyah');
    assert.equal(one.status, 200, JSON.stringify(one.body));
    const two = await say(sessionId, 'Please have someone call me, I am Sara');
    assert.equal(two.status, 200, JSON.stringify(two.body));
    assert.equal(two.body.leadCaptured, true);
    assert.ok(two.body.actions.some((a) => a.type === 'show_listing' && a.listing.id === LISTING.id), 'the card');
    const lead = app.db.db.prepare("SELECT * FROM leads WHERE channel = 'concierge_chat'").get();
    assert.ok(lead, 'a concierge_chat lead');
    assert.equal(lead.phone_e164, '966500000011', 'the typed number, never the model\'s');
    assert.equal(lead.name, 'Sara');
    assert.equal(app.db.db.prepare("SELECT COUNT(*) n FROM leads WHERE phone_e164 = '966500000099'").get().n, 0);
    assert.equal(app.store.getSession(sessionId).leadCaptured, true);
    assert.equal(ai.calls.length, 4);
    for (const c of ai.calls) {
      assert.equal(/0{3}[\s-]?0011|5000000011|500000011/.test(c.raw), false, 'no OpenAI body carries the digits');
    }
    assert.ok(ai.calls[0].raw.includes('[phone]'), 'the model sees [phone] instead');
    assert.ok(ai.calls[0].raw.includes('## On the website'));
    const three = await say(sessionId, 'Book me Sunday at 10');
    assert.equal(three.status, 200);
    assert.ok(ai.calls[5].raw.includes('tool_not_offered'), 'book_viewing on the website answers tool_not_offered');
    assert.equal(app.db.db.prepare('SELECT COUNT(*) n FROM viewing_bookings').get().n, 0, 'nothing booked');
  });
});

test('real brain: a mobile typed as 966 05x (no +, with the 0) is saved on the enquiry, and no OpenAI request carries its digits (bona.u06.ar.1)', async () => {
  for (const typed of ['966 055 000 0011', '٩٦٦٠٥٥٠٠٠٠٠١١', '0966 55 000 0011', '966 055 000 0022 / 055 000 0011']) {
    const openai = [aiTools(['create_lead', { name: 'Sara', interest: 'a villa' }]), aiText('Thank you, a principal will be in touch.')];
    await withWeb({ realBrain: true, openai }, async ({ app, open, say, ai }) => {
      const { sessionId } = await open({ locale: 'en' });
      const r = await say(sessionId, `I am Sara, my number is ${typed}. I want a villa`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const lead = app.db.db.prepare("SELECT phone_e164 FROM leads WHERE channel = 'concierge_chat'").get();
      assert.equal(lead?.phone_e164, '966550000011', typed);
      assert.ok(ai.calls[0].raw.includes('my number is [phone]. I want a villa'), 'the model sees [phone] instead');
      for (const c of ai.calls) assert.equal(/550000011|0{3}[\s-]?0011|٠٠١١/.test(c.raw), false, 'no OpenAI body carries the digits');
      assert.ok(ai.calls[1].raw.includes('\\"phone_on_file\\":true'), 'the model is told that the phone is on file');
    });
  }
});

test('T28 r1 (Claude B2): Bona\'s own number, however the visitor writes it, is never kept as the visitor\'s phone', async () => {
  for (const bona of ['+966 57 626 7694', '0576267694', '00966576267694', '٠٥٧٦٢٦٧٦٩٤', 'wa.me/966576267694', '966 057 626 7694', '0966576267694']) {
    const openai = [aiText('Thanks, Sara.'), aiTools(['create_lead', { name: 'Sara', interest: 'a villa' }]), aiText('Saved; a principal will be in touch.')];
    await withWeb({ realBrain: true, openai }, async ({ app, open, say }) => {
      const { sessionId } = await open({ locale: 'en' });
      assert.equal((await say(sessionId, 'I am Sara, my number is 050 000 0011')).status, 200);
      const r = await say(sessionId, `ok, or should I just text you on ${bona}?`);
      assert.equal(r.status, 200, bona);
      assert.equal(r.body.leadCaptured, true, bona);
      const lead = app.db.db.prepare("SELECT phone_e164 FROM leads WHERE channel = 'concierge_chat'").get();
      assert.equal(lead.phone_e164, '966500000011', `${bona}: the visitor's own number`);
      assert.equal(app.db.db.prepare("SELECT COUNT(*) n FROM leads WHERE phone_e164 = '966576267694'").get().n, 0, bona);
    });
  }
  // Only Bona's number: the visitor's phone stays unknown (create_lead says phone_on_file false; the prompt asks once).
  const openai = [aiTools(['create_lead', { name: 'Omar', interest: 'land' }]), aiText('Thank you, Omar.')];
  await withWeb({ realBrain: true, openai }, async ({ app, open, say, ai }) => {
    const { sessionId } = await open({ locale: 'en' });
    assert.equal((await say(sessionId, 'I am Omar, I will text you on +966 57 626 7694')).status, 200);
    assert.equal(app.store.getSession(sessionId).contactPhone, null);
    assert.equal(app.db.db.prepare("SELECT COUNT(*) n FROM leads WHERE phone_e164 = '966576267694'").get().n, 0);
    assert.ok(ai.calls[1].raw.includes('\\"phone_on_file\\":false'), 'the model is told no phone is on file');
  });
});

test('T28 r2 (Claude note): the licensed advertiser\'s number (site.json advertiser.phone, on social posts) typed after the visitor\'s own is never kept as the visitor\'s phone', async () => {
  const openai = [aiText('Thanks, Sara.'), aiTools(['create_lead', { name: 'Sara', interest: 'a villa' }]), aiText('Saved; a principal will be in touch.')];
  await withWeb({ realBrain: true, openai }, async ({ app, open, say }) => {
    const { sessionId } = await open({ locale: 'en' });
    assert.equal((await say(sessionId, 'I am Sara, my number is 050 000 0011')).status, 200);
    const r = await say(sessionId, 'I saw your ad, it said call +966 59 329 6933. Is that you?');
    assert.equal(r.status, 200);
    assert.equal(r.body.leadCaptured, true);
    assert.equal(app.db.db.prepare("SELECT phone_e164 FROM leads WHERE channel = 'concierge_chat'").get().phone_e164, '966500000011');
    assert.equal(app.db.db.prepare("SELECT COUNT(*) n FROM leads WHERE phone_e164 = '966593296933'").get().n, 0);
  });
});

/* ---------------- T28 r2 (Claude r2): the reply guard, the price rules and the publication rules hold on route web ---------------- */

/** The tool outputs the model was handed (function_call_output items), as parsed JSON, from one request body. */
const outputsIn = (call) => (call.body?.input ?? []).filter((i) => i.type === 'function_call_output').map((i) => JSON.parse(i.output));
const INVENTED = 'SAR 4,321,987';
/** The one fixed line with a WhatsApp button, no number in it, and nothing else (no card, no link). */
function assertFixedLine(r, label) {
  assert.equal(r.status, 200, label);
  assert.equal(r.body.messages.length, 1, label);
  assert.match(r.body.messages[0].text, /WhatsApp/, label);
  assert.doesNotMatch(r.body.messages[0].text, /\d/, `${label}: no number, no price`);
  assert.deepEqual(r.body.actions, [{ type: 'whatsapp', message: '' }], `${label}: a WhatsApp button with no text`);
}

test('T28 r2 (Claude r2): real brain on route web: a price a tool returned this turn passes; an invented one (in the text, inside a [[whatsapp:]] marker, or carried from an earlier turn) is the fixed line', async () => {
  const price = inventory.row(LISTING).price_en;
  assert.match(String(price), /\d/, 'the listing has a published price');
  const search = aiTools(['search_properties', { district: LISTING.location.district.en }]);
  // (a) The tool's own price, as the tool wrote it.
  await withWeb({ realBrain: true, openai: [search, aiText(`One home matches: ${price}.`)] }, async ({ open, say, ai, logs }) => {
    const { sessionId } = await open();
    const r = await say(sessionId, 'Any villas in that district?');
    assert.equal(r.status, 200);
    assert.equal(r.body.messages[0].text, `One home matches: ${price}.`);
    assert.equal(ai.calls.length, 2, 'no repair');
    assert.ok(outputsIn(ai.calls[1]).some((o) => JSON.stringify(o).includes(price)), 'the price came from the tool');
    assert.equal(logs.filter((e) => e.evt === 'brain.guard').length, 0);
  });
  // (b) An invented price: in the text, then only inside a WhatsApp marker. The draft and its one repair both fail.
  for (const [label, draft] of [['in the text', `It is yours for ${INVENTED}.`], ['inside a whatsapp marker', `Happy to help. [[whatsapp:I want the villa at ${INVENTED}]]`]]) {
    await withWeb({ realBrain: true, openai: [search, aiText(draft), aiText(draft)] }, async ({ open, say, ai, logs }) => {
      const { sessionId } = await open();
      const r = await say(sessionId, 'What is the price?');
      assert.ok(!outputsIn(ai.calls[1]).some((o) => JSON.stringify(o).includes('4,321,987')), `${label}: no tool returned it`);
      assertFixedLine(r, label);
      assert.doesNotMatch(JSON.stringify(r.body), /4,321,987|4321987/, label);
      assert.equal(ai.calls.length, 3, `${label}: the draft and one repair`);
      assert.ok(logs.some((e) => e.evt === 'brain.guard'), `${label}: the guard said why`);
    });
  }
  // (c) A price from an earlier turn, not returned by a tool in this one: the website hands the guard no earlier replies.
  await withWeb({ realBrain: true, openai: [search, aiText(`One home matches: ${price}.`), aiText(`As I said, ${price}.`), aiText(`Again, ${price}.`)] }, async ({ open, say }) => {
    const { sessionId } = await open();
    assert.equal((await say(sessionId, 'Any villas in that district?')).body.messages[0].text, `One home matches: ${price}.`);
    const r = await say(sessionId, 'How much was it again?');
    assertFixedLine(r, 'an earlier turn\'s price');
    assert.ok(!JSON.stringify(r.body).includes(price));
  });
});

test('T28 r2 (Claude r2): real brain on route web: over-cap land (LND-011) and an unpublished home (VIL-022) are in no tool result, get no card or link, and a reply with their price is the fixed line', async () => {
  for (const [label, ref, slug, amount] of [
    ['over-cap land LND-011', 'LND-011', 'corniche-road-waterfront-land', 'SAR 578,784,000'],
    ['unpublished VIL-022', 'VIL-022', 'classic-mansion-al-shati-6', 'SAR 18,000,000'],
  ]) {
    // The served inventory (listings.json, built by scripts/curate/build.mjs under the cap and the owner's list) has neither.
    assert.equal(inventory.all().some((l) => l.sourceRef === ref || l.slug === slug), false, `${label}: not in the served inventory`);
    const openai = [
      aiTools(['show_property', { id: ref }], ['show_property', { slug }], ['listing_details', { listing_id: ref }], ['listing_details', { listing_id: slug }], ['search_units', { listing_id: ref }]),
      aiTools(['search_properties', { query: slug.replace(/-/g, ' ') }]),
      aiText(`That one is ${amount}. [[navigate:/properties/${slug}/]]`),
      aiText(`Yes, ${amount}. [[navigate:/properties/${slug}/]]`),
      aiTools(['search_properties', { kind: 'land', minPrice: 50_000_000 }]),
      aiText('No land at that price is on the site.'),
    ];
    await withWeb({ realBrain: true, openai }, async ({ app, open, say, ai }) => {
      const { sessionId } = await open();
      const r = await say(sessionId, `Tell me about ${ref}`);
      const [byId, bySlug, detailsById, detailsBySlug, units, found] = outputsIn(ai.calls[2]);
      assert.equal(byId.reason, 'not_found', `${label}: show_property by id`);
      assert.equal(bySlug.reason, 'not_found', `${label}: show_property by slug`);
      assert.deepEqual(detailsById, { found: false }, `${label}: listing_details by id`);
      assert.deepEqual(detailsBySlug, { found: false }, `${label}: listing_details by slug`);
      const digits = amount.replace(/\D/g, '');
      const leaks = (o) => new RegExp(`${ref}|${slug}|${amount.replace(/^SAR /, '')}|${digits}`).test(JSON.stringify(o));
      for (const o of [units, found]) assert.equal(leaks(o), false, `${label}: search_units / search_properties never return it`);
      assertFixedLine(r, label);
      assert.doesNotMatch(JSON.stringify(r.body), new RegExp(`${slug}|${digits}|${amount.replace(/^SAR /, '')}`), label);
      // A search may still card other published homes it matched (the Corniche); never this one.
      const cards = app.store.getSession(sessionId).cards ?? [];
      assert.equal(cards.some((c) => c.slug === slug || leaks(c)), false, `${label}: no card of it`);
      // A search at or above the cap finds no land at all.
      const r2 = await say(sessionId, 'Any land over SAR 50 million?');
      assert.equal(r2.status, 200);
      const [over] = outputsIn(ai.calls.at(-1));
      assert.equal(over.count ?? over.results?.length ?? 0, 0, `${label}: no land at or above the cap`);
      assert.equal(leaks(over), false, label);
    });
  }
});

test('T28 r1 (Codex 4): /v1/chat/end while a reply is still running ends the chat after that reply: create_lead still gets the typed phone, and the transcript keeps the last exchange', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const openai = [
    async () => { await gate; return aiTools(['create_lead', { name: 'Sara', interest: 'a villa' }]); },
    aiText('Thank you, Sara. A principal will be in touch.'),
  ];
  await withWeb({ realBrain: true, openai }, async ({ app, open, say, call, chats, ai }) => {
    const { sessionId } = await open({ locale: 'en' });
    const pending = say(sessionId, 'I am Sara, 050 000 0011, please call me about a villa');
    try {
      while (ai.calls.length === 0) await new Promise((resolve) => { setTimeout(resolve, 5); });
      assert.deepEqual(await (await call('/v1/chat/end', { sessionId })).json(), { ok: true });
      assert.deepEqual(chats(), [], 'no line while the reply runs');
      assert.equal((await say(sessionId, 'are you there?')).status, 429, 'one message at a time, still');
    } finally {
      release(); // a failed check above must not leave the reply (and the server) hanging
    }
    const r = await pending;
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.leadCaptured, true);
    const lead = app.db.db.prepare("SELECT phone_e164 FROM leads WHERE channel = 'concierge_chat'").get();
    assert.equal(lead?.phone_e164, '966500000011', 'the typed number reached create_lead');
    const lines = chats();
    assert.equal(lines.length, 1, 'one line, once the reply is done');
    assert.equal(lines[0].end, 'end');
    assert.equal(lines[0].turns, 1);
    assert.equal(lines[0].leadCaptured, true);
    assert.ok(lines[0].transcript.endsWith('\nAgent: Thank you, Sara. A principal will be in touch.'), lines[0].transcript);
    assert.equal(app.store.getSession(sessionId), null, 'ended');
    assert.equal((await say(sessionId, 'hello?')).status, 404);
  });
});

test('T28 r1: with the switch on /v1/call/token opens no Retell call (503 not_provisioned, the calls unit given back); off it is main\'s', async () => {
  await withWeb({}, async ({ app, call, retell }) => {
    const r = await call('/v1/call/token', { locale: 'en' });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, 'not_provisioned');
    assert.deepEqual(retell.calls, []);
    assert.equal(app.budget.counters().calls, 0, 'refunded');
  });
  await withWeb({ on: false }, async ({ call, retell }) => {
    const r = await call('/v1/call/token', { locale: 'en' });
    assert.equal(r.status, 200);
    assert.deepEqual(retell.calls.map(([k]) => k), ['createWebCall']);
  });
});

/* ---------------- limits ---------------- */

test('switch on: the 41st message of a session is 429 session_limit; a second message while one runs is 429 busy', async () => {
  const brain = createFakeBrain({ turns: Array.from({ length: 50 }, () => () => brainReply('Ok.')) });
  await withWeb({ brain }, async ({ open, say }) => {
    const { sessionId } = await open();
    for (let i = 0; i < 40; i += 1) assert.equal((await say(sessionId, `m${i}`)).status, 200, `turn ${i + 1}`);
    const over = await say(sessionId, 'one more');
    assert.equal(over.status, 429);
    assert.deepEqual(over.body, { error: 'session_limit' });
    assert.equal(brain.calls.length, 40);
  });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = createFakeBrain({ turns: [async () => { await gate; return brainReply('Done.'); }, () => brainReply('Next.')] });
  await withWeb({ brain: slow }, async ({ open, say }) => {
    const { sessionId } = await open();
    const first = say(sessionId, 'first');
    while (slow.calls.length === 0) await new Promise((r) => setTimeout(r, 5));
    const parallel = await say(sessionId, 'second');
    assert.equal(parallel.status, 429);
    assert.deepEqual(parallel.body, { error: 'busy' });
    release();
    assert.equal((await first).status, 200);
    assert.equal(slow.calls.length, 1, 'the parallel message never reached the brain');
    assert.equal((await say(sessionId, 'third')).status, 200, 'free again once the first answered');
  });
});

test('switch on: the website stops at half of the brain\'s day or month $ stop, so WhatsApp keeps the other half (no model call; one journal line a day)', async () => {
  for (const [ops, config, refused] of [
    [{ usdToday: 10, usdMonth: 10 }, { brainDayStopUsd: 20, brainMonthStopUsd: 300 }, true],
    [{ usdToday: 1, usdMonth: 150 }, { brainDayStopUsd: 20, brainMonthStopUsd: 300 }, true],
    [{ usdToday: 9.99, usdMonth: 149.99 }, { brainDayStopUsd: 20, brainMonthStopUsd: 300 }, false],
    [{ usdToday: 5, usdMonth: 25 }, { brainDayStopUsd: 20, brainMonthStopUsd: 50 }, true],
  ]) {
    const brain = createFakeBrain({ turns: [() => brainReply('Hi.'), () => brainReply('Hi.')] });
    brain.ops = () => ops;
    await withWeb({ brain, config }, async ({ open, say, logs }) => {
      const { sessionId } = await open();
      const a = await say(sessionId, 'hello');
      const b = await say(sessionId, 'hello again');
      if (refused) {
        assert.deepEqual([a.status, b.status], [503, 503], JSON.stringify(ops));
        assert.deepEqual(a.body, { error: 'ai_unavailable' });
        assert.equal(brain.calls.length, 0, 'no model call');
        assert.equal(logs.filter((e) => e.evt === 'chat.web_share').length, 1, 'one journal line a day');
      } else {
        assert.deepEqual([a.status, b.status], [200, 200], JSON.stringify(ops));
        assert.equal(brain.calls.length, 2);
      }
    });
  }
});

test('the owner\'s lower AI spend limits (Team page) set the website\'s half too; above the env ceiling, junk or cleared, the ceiling holds', async () => {
  for (const [limits, ops, refused] of [
    [{ brain_day_stop_usd: '3' }, { usdToday: 1.5, usdMonth: 1.5 }, true], // half of the owner's $3
    [{ brain_day_stop_usd: '3' }, { usdToday: 1.49, usdMonth: 1.49 }, false],
    [{ brain_month_stop_usd: '10' }, { usdToday: 1, usdMonth: 5 }, true], // half of the owner's $10 month
    [{ brain_day_stop_usd: '0' }, { usdToday: 0, usdMonth: 0 }, true], // 0 = no AI spend
    [{ brain_day_stop_usd: '999999' }, { usdToday: 10, usdMonth: 10 }, true], // never above the $20 ceiling's half
    [{ brain_day_stop_usd: '' }, { usdToday: 9.99, usdMonth: 9.99 }, false], // cleared: the ceiling
  ]) {
    const brain = createFakeBrain({ turns: [() => brainReply('Hi.'), () => brainReply('Hi.')] });
    brain.ops = () => ops;
    await withWeb({ brain, config: { brainDayStopUsd: 20, brainMonthStopUsd: 300 } }, async ({ app, open, say }) => {
      for (const [k, v] of Object.entries(limits)) app.team.setSetting(k, v);
      const { sessionId } = await open();
      const a = await say(sessionId, 'hello');
      assert.equal(a.status, refused ? 503 : 200, JSON.stringify({ limits, ops }));
      assert.equal(brain.calls.length, refused ? 0 : 1);
    });
  }
  // A stored limit that is junk (set by hand outside the store's rules) is the ceiling too.
  for (const [junk, ops, refused] of [['-5', { usdToday: 9.99, usdMonth: 9.99 }, false], ['1e3', { usdToday: 10, usdMonth: 10 }, true], ['0.5', { usdToday: 1, usdMonth: 1 }, false]]) {
    const brain = createFakeBrain({ turns: [() => brainReply('Hi.')] });
    brain.ops = () => ops;
    await withWeb({ brain, config: { brainDayStopUsd: 20, brainMonthStopUsd: 300 } }, async ({ app, open, say }) => {
      app.db.db.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES ('brain_day_stop_usd', ?, 0, 'hand')").run(junk);
      const { sessionId } = await open();
      assert.equal((await say(sessionId, 'hello')).status, refused ? 503 : 200, junk);
    });
  }
  // A limit that cannot be read is the ceiling: under its half the website answers, at it the website stops.
  for (const [ops, refused] of [[{ usdToday: 9.99, usdMonth: 9.99 }, false], [{ usdToday: 10, usdMonth: 10 }, true]]) {
    const brain = createFakeBrain({ turns: [() => brainReply('Hi.')] });
    brain.ops = () => ops;
    await withWeb({ brain, config: { brainDayStopUsd: 20, brainMonthStopUsd: 300 } }, async ({ app, open, say }) => {
      const real = app.team.getSetting.bind(app.team);
      app.team.getSetting = (k) => { if (String(k).endsWith('_stop_usd')) throw new Error('database is locked'); return real(k); };
      const { sessionId } = await open();
      assert.equal((await say(sessionId, 'hello')).status, refused ? 503 : 200, JSON.stringify(ops));
    });
  }
});

/* ---------------- the month alert on a refused website turn (Codex 1 and 3, fix round 2) ---------------- */

const alertRows = (app) => app.db.db.prepare("SELECT dedupe_key, status FROM owner_notes WHERE dedupe_key LIKE 'al:brain_spend:%'").all();
const MONTH_ALERT_RIG = { realBrain: true, config: { brainMonthAlertUsd: 40, brainMonthStopUsd: 80, brainDayStopUsd: 1000 } };
/** $40.10 counted in the month (above the $40 alert, above half of the $80 stop), the 80% marker already set. */
const dueAlertState = (app) => {
  app.team.setSetting('brain_usd_month', '2026-12:40100000');
  app.team.setSetting('brain_month_alerted', '2026-12:80');
};

test('fix round 2 (Codex 1): a month alert that is due goes out on a website message the spend limit refuses (HTTP 503), once', async () => {
  await withWeb(MONTH_ALERT_RIG, async ({ app, open, say, ai }) => {
    dueAlertState(app);
    const { sessionId } = await open();
    const a = await say(sessionId, 'hello');
    assert.equal(a.status, 503, 'the website limit is reached');
    assert.equal(ai.calls.length, 0, 'no model call');
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:100', 'the alert due was sent');
    assert.equal(alertRows(app).filter((r) => r.dedupe_key.startsWith('al:brain_spend:100:')).length, 1);
    assert.equal((await say(sessionId, 'again')).status, 503);
    assert.equal(alertRows(app).filter((r) => r.dedupe_key.startsWith('al:brain_spend:100:')).length, 1, 'once');
  });
});

test('fix round 2 (Codex 3): a month alert whose owner note could not be queued keeps its marker back, and goes out on the next website message once the store works', async () => {
  await withWeb(MONTH_ALERT_RIG, async ({ app, open, say }) => {
    dueAlertState(app);
    app.db.db.exec(`CREATE TRIGGER refuse_note BEFORE INSERT ON owner_notes BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    const { sessionId } = await open();
    assert.equal((await say(sessionId, 'hello')).status, 503);
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:80', 'the marker did not advance: no note was queued');
    assert.deepEqual(alertRows(app), []);
    app.db.db.exec('DROP TRIGGER refuse_note');
    assert.equal((await say(sessionId, 'hello again')).status, 503);
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:100');
    assert.equal(alertRows(app).filter((r) => r.dedupe_key.startsWith('al:brain_spend:100:')).length, 1, 'the alert went out');
  });
});

test('Part D fix round 2 (G5): at the owner\'s $0 limit a website message is refused before any turn, and the brain\'s stop alert still goes to the owner, once a day', async () => {
  await withWeb(MONTH_ALERT_RIG, async ({ app, open, say, ai }) => {
    app.team.setSetting('brain_day_stop_usd', '0');
    const { sessionId } = await open();
    assert.equal((await say(sessionId, 'hello')).status, 503);
    assert.equal((await say(sessionId, 'hello again')).status, 503);
    assert.equal(ai.calls.length, 0, 'no model call');
    const stops = app.db.db.prepare("SELECT meta FROM owner_notes WHERE dedupe_key LIKE 'al:brain_spend:stop:%'").all().map((r) => JSON.parse(r.meta));
    assert.deepEqual(stops.map(({ since, ...m }) => m), [{ alert: 'brain_spend', level: 'stop', stop: 'day', own: 1, usd: 0 }], 'one stop note, in the owner\'s own words');
  });
});

/* ---------------- fix round 3 (Codex 27e884a, points 1, 2 and 4, through the handler) ---------------- */

test('fix round 3 (Codex 1): a month alert whose note insert AND marker restore the store refuses is not lost: once both faults clear, the next website message sends it, once', async () => {
  await withWeb(MONTH_ALERT_RIG, async ({ app, open, say }) => {
    dueAlertState(app);
    app.db.db.exec(`CREATE TRIGGER refuse_note BEFORE INSERT ON owner_notes BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    // The write that would put the 80% marker back (fix round 2's restore) is refused too.
    app.db.db.exec(`CREATE TRIGGER refuse_restore BEFORE UPDATE ON settings WHEN NEW.key = 'brain_month_alerted' AND NEW.value = '2026-12:80' BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    const { sessionId } = await open();
    assert.equal((await say(sessionId, 'hello')).status, 503);
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:80', 'no note, so no 100% marker either');
    assert.deepEqual(alertRows(app), []);
    app.db.db.exec('DROP TRIGGER refuse_note');
    app.db.db.exec('DROP TRIGGER refuse_restore');
    assert.equal((await say(sessionId, 'hello again')).status, 503);
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:100');
    assert.equal(alertRows(app).filter((r) => r.dedupe_key.startsWith('al:brain_spend:100:')).length, 1, 'the alert went out');
    assert.equal((await say(sessionId, 'and again')).status, 503);
    assert.equal(alertRows(app).filter((r) => r.dedupe_key.startsWith('al:brain_spend:100:')).length, 1, 'once');
  });
});

test('fix round 3 (Codex 2): a month counter with a stray character after its $40.10 is never read as zero: the website message is refused (503) with no model call, the stored value stays, and the owner gets one brain_meter note', async () => {
  await withWeb(MONTH_ALERT_RIG, async ({ app, open, say, ai }) => {
    app.team.setSetting('brain_month_alerted', '2026-12:80');
    const junk = '2026-12:40100000x';
    app.db.db.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES ('brain_usd_month', ?, 1, 'x') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(junk);
    const { sessionId } = await open();
    assert.equal((await say(sessionId, 'hello')).status, 503);
    assert.equal(ai.calls.length, 0, 'no model call');
    assert.equal(app.team.getSetting('brain_usd_month'), junk, 'the value stays as it is');
    assert.equal(app.team.getSetting('brain_usd_day'), '', 'nothing counted');
    const meterRows = () => app.db.db.prepare("SELECT dedupe_key FROM owner_notes WHERE dedupe_key LIKE 'al:brain_meter:%'").all();
    assert.equal(meterRows().length, 1, 'the owner is told');
    assert.equal((await say(sessionId, 'again')).status, 503);
    assert.equal(ai.calls.length, 0);
    assert.equal(meterRows().length, 1, 'once');
    assert.equal(app.team.getSetting('brain_usd_month'), junk);
  });
});

test('fix round 3 (Codex 4 and 3): a paid website message that ends in 503 (a provider 401) stays in the transcript, and brain.turn journals what the counters took', async () => {
  const AUTH = { status: 401, json: { error: { type: 'invalid_request_error', code: 'invalid_api_key', message: 'Incorrect API key provided' } } };
  await withWeb({ realBrain: true, openai: [AUTH] }, async ({ app, open, say, call, chats, ai, logs }) => {
    const { sessionId } = await open();
    assert.equal((await say(sessionId, 'Do you have villas in Al Khalidiyah?')).status, 503);
    assert.equal(ai.calls.length, 1, 'the provider got the message (paid)');
    assert.deepEqual(await (await call('/v1/chat/end', { sessionId })).json(), { ok: true });
    const [line] = chats();
    assert.equal(line.turns, 1);
    assert.equal(line.transcript, "Agent: Hello, I'm Bona's AI assistant. How can I help you today?\nUser: Do you have villas in Al Khalidiyah?", 'the visitor\'s message is kept');
    const month = Number(/:(\d+)$/.exec(app.team.getSetting('brain_usd_month'))[1]);
    assert.ok(month > 0, 'counted');
    const turn = logs.filter((e) => e.evt === 'brain.turn').at(-1);
    assert.equal(turn.code, 'auth');
    assert.equal(Math.round(turn.usd * 1e6), month, 'the journal says what the counters hold');
  });
});

/* ---------------- fix round 4 (Codex f391c1c, points 1, 4 and 5, and Claude's note 3, through the handler) ---------------- */

test('fix round 4 (Codex 1): a month alert whose note insert the store skips without an error (no note queued) is not lost: the marker stays at 80%, and once the fault clears the next website message sends it, once', async () => {
  await withWeb(MONTH_ALERT_RIG, async ({ app, open, say }) => {
    dueAlertState(app);
    app.db.db.exec('CREATE TRIGGER skip_note BEFORE INSERT ON owner_notes BEGIN SELECT RAISE(IGNORE); END');
    const { sessionId } = await open();
    assert.equal((await say(sessionId, 'hello')).status, 503);
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:80', 'no note queued, so no 100% marker');
    assert.deepEqual(alertRows(app), []);
    app.db.db.exec('DROP TRIGGER skip_note');
    assert.equal((await say(sessionId, 'hello again')).status, 503);
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:100');
    assert.equal(alertRows(app).filter((r) => r.dedupe_key.startsWith('al:brain_spend:100:')).length, 1, 'the alert went out');
    assert.equal((await say(sessionId, 'and again')).status, 503);
    assert.equal(alertRows(app).filter((r) => r.dedupe_key.startsWith('al:brain_spend:100:')).length, 1, 'once');
  });
});

test('fix round 4 (Codex 1): a marker write the store skips without an error commits no note: once the fault clears, the next website message writes the marker and sends the alert, once', async () => {
  await withWeb(MONTH_ALERT_RIG, async ({ app, open, say }) => {
    dueAlertState(app);
    app.db.db.exec(`CREATE TRIGGER skip_marker BEFORE UPDATE ON settings WHEN NEW.key = 'brain_month_alerted' BEGIN SELECT RAISE(IGNORE); END`);
    const { sessionId } = await open();
    assert.equal((await say(sessionId, 'hello')).status, 503);
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:80');
    assert.deepEqual(alertRows(app), [], 'no note without its marker');
    app.db.db.exec('DROP TRIGGER skip_marker');
    assert.equal((await say(sessionId, 'hello again')).status, 503);
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:100');
    assert.equal(alertRows(app).filter((r) => r.dedupe_key.startsWith('al:brain_spend:100:')).length, 1, 'the alert went out');
    assert.equal((await say(sessionId, 'and again')).status, 503);
    assert.equal(alertRows(app).filter((r) => r.dedupe_key.startsWith('al:brain_spend:100:')).length, 1, 'once');
  });
});

test('fix round 4 (Codex 4): a restart an hour later, against the same database and the same damaged counter, queues no second brain_meter note that Riyadh day', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-web-restart-'));
  const dbFile = path.join(dir, 'bona.db');
  const meterRows = (app) => app.db.db.prepare("SELECT dedupe_key FROM owner_notes WHERE dedupe_key LIKE 'al:brain_meter:%'").all();
  const rig = { ...MONTH_ALERT_RIG, config: { ...MONTH_ALERT_RIG.config, dbFile } };
  try {
    await withWeb(rig, async ({ app, open, say }) => {
      app.db.db.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES ('brain_usd_month', '2026-12:40100000x', 1, 'x') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
      const { sessionId } = await open();
      assert.equal((await say(sessionId, 'hello')).status, 503);
      assert.equal(meterRows(app).length, 1, 'the owner is told');
    });
    await withWeb(rig, async ({ app, open, say, advance, ai }) => {
      advance(60 * 60 * 1000); // the restarted process, an hour later, the same Riyadh day
      const { sessionId } = await open();
      assert.equal((await say(sessionId, 'hello')).status, 503);
      assert.equal((await say(sessionId, 'hello again')).status, 503);
      assert.equal(ai.calls.length, 0, 'no model call');
      assert.equal(meterRows(app).length, 1, 'still one note that day');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fix round 4 (Codex 5): a phone number across the 2,000-character cut is masked whole: no piece of it reaches the model in clear, and it is kept for create_lead', async () => {
  await withWeb({ realBrain: true, openai: [aiText('Thank you, a principal will call you.')] }, async ({ app, open, say, ai }) => {
    const { sessionId } = await open();
    const head = `${'I am looking for a villa with a garden. '.repeat(50).slice(0, 1985).trimEnd()} call me `;
    assert.ok(head.length < 2000 && head.length + '+966 50 000 0042'.length > 2000, 'the fixture: the number crosses the cut');
    const r = await say(sessionId, `${head}+966 50 000 0042 please`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(ai.calls.length, 1);
    assert.ok(ai.calls[0].raw.includes('call me [phone]'), 'the model sees [phone]');
    assert.equal(/\+966 50 0|966500000042|000 0042/.test(ai.calls[0].raw), false, 'no piece of the number in clear');
    assert.equal(app.store.getSession(sessionId).contactPhone, '966500000042', 'the number is kept whole');
    const kept = app.store.getSession(sessionId).history.find((h) => h.role === 'user').content;
    assert.equal(kept, `${head}+966 50 000 0042`, 'the message is cut after the number');
  });
});

test('fix round 4 (Claude f391c1c note 3): "Try again" after a 503 sends the same message again: the history and the transcript keep it once, and the model reads it once, as the new turn\'s', async () => {
  const brain = createFakeBrain({ turns: [brainError('down'), () => brainReply('We have two villas there.'), () => brainReply('Yes.')] });
  await withWeb({ brain }, async ({ open, say, call, chats }) => {
    const { sessionId } = await open();
    const text = 'Do you have villas in Al Khalidiyah?';
    assert.equal((await say(sessionId, text)).status, 503);
    assert.equal((await say(sessionId, text)).status, 200, 'Try again');
    assert.deepEqual(brain.calls[1].history, [], 'the unanswered copy is not in the history the model reads');
    assert.equal(brain.calls[1].batchText, text);
    // The same words after an answer are a new message.
    assert.equal((await say(sessionId, text)).status, 200);
    assert.deepEqual(brain.calls[2].history, [{ role: 'user', content: text }, { role: 'assistant', content: 'We have two villas there.' }]);
    assert.deepEqual(await (await call('/v1/chat/end', { sessionId })).json(), { ok: true });
    const [line] = chats();
    assert.equal(line.transcript, [
      "Agent: Hello, I'm Bona's AI assistant. How can I help you today?",
      `User: ${text}`, 'Agent: We have two villas there.', `User: ${text}`, 'Agent: Yes.',
    ].join('\n'));
    assert.equal(line.turns, 3);
  });
});

/* ---------------- fix round 5 (Codex r4 Medium and Low, Claude r4 Lows, through the handler) ---------------- */

test('fix round 5 (Codex r4 Medium): a brain_meter note queued and then dropped because the owner paused his notes before it went is queued again by the next refused website message once they are on, and goes out exactly once', async () => {
  const sent = [];
  let holding = true; // the transport refuses as the Sending switch does: the ledger keeps the note queued, not gone
  const options = { sendWhatsApp: async (text) => (holding ? { ok: false, error: 'sending_disabled', failure: 'local' } : (sent.push(text), { ok: true })) };
  await withWeb({ ...MONTH_ALERT_RIG, options }, async ({ app, open, say, advance }) => {
    const meter = () => app.db.db.prepare("SELECT dedupe_key, status FROM owner_notes WHERE dedupe_key LIKE 'al:brain_meter:%'").all().map((r) => ({ ...r }));
    const meterSent = () => sent.filter((t) => /spend counter/.test(t)).length;
    app.db.db.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES ('brain_usd_month', '2026-12:40100000x', 1, 'x') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const { sessionId } = await open();
    assert.equal((await say(sessionId, 'hello')).status, 503);
    assert.deepEqual(meter(), [{ dedupe_key: 'al:brain_meter:2026-12-03', status: 'queued' }], 'queued, not sent yet');
    // The owner pauses his notes before it goes: the next ledger pass drops it.
    app.team.setSetting('owner_notes', '0');
    await app.notes.tick();
    assert.deepEqual(meter(), [{ dedupe_key: 'al:brain_meter:2026-12-03', status: 'dropped' }]);
    // Notes on again: the next refused website message asks the ledger again, which queues the day's note again.
    app.team.setSetting('owner_notes', '1');
    assert.equal((await say(sessionId, 'hello again')).status, 503);
    assert.deepEqual(meter(), [{ dedupe_key: 'al:brain_meter:2026-12-03', status: 'queued' }], 'queued again, the same row');
    holding = false;
    advance(60_000); // past the transport's hold
    await app.notes.tick();
    assert.equal(meterSent(), 1, 'the owner gets it');
    assert.equal(meter()[0].status, 'sent');
    assert.equal((await say(sessionId, 'and again')).status, 503);
    advance(60_000);
    await app.notes.tick();
    assert.equal(meterSent(), 1, 'exactly once that day');
    assert.equal(meter().length, 1);
  });
});

test('fix round 5 (Claude r4 Low): while owner notes are off, a website message with a month alert due logs brain.alert_unsent once (a reply with a tool round included), never twice; once notes are on the next message sends the alert', async () => {
  const rig = { realBrain: true, config: { brainMonthAlertUsd: 40, brainMonthStopUsd: 200, brainDayStopUsd: 1000 } };
  const openai = [aiTools(['search_properties', { district: 'Al Khalidiyah' }]), aiText('One home matches.'), aiText('Hi.'), aiText('Hi.')];
  await withWeb({ ...rig, openai }, async ({ app, open, say, logs, ai }) => {
    dueAlertState(app);
    app.team.setSetting('owner_notes', '0');
    const unsent = () => logs.filter((e) => e.evt === 'brain.alert_unsent').length;
    const { sessionId } = await open();
    assert.equal((await say(sessionId, 'Villas in Al Khalidiyah?')).status, 200);
    assert.equal(ai.calls.length, 2, 'the fixture: a tool round, two requests');
    assert.equal(unsent(), 1, 'one line for the message');
    assert.equal((await say(sessionId, 'thanks')).status, 200);
    assert.equal(unsent(), 2, 'one more for the next message');
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:80', 'still due');
    app.team.setSetting('owner_notes', '1');
    assert.equal((await say(sessionId, 'one more question')).status, 200);
    assert.equal(unsent(), 2);
    assert.equal(app.team.getSetting('brain_month_alerted'), '2026-12:100');
    assert.equal(alertRows(app).filter((r) => r.dedupe_key.startsWith('al:brain_spend:100:')).length, 1);
  });
});

test('fix round 5 (Claude r4 Low): a message that is one masked run from its start to far past the cut is 413 message_too_long (no model call, nothing counted), never 400 "text is required"; an empty message is still 400', async () => {
  await withWeb({ realBrain: true }, async ({ app, open, say, ai }) => {
    const { sessionId } = await open();
    const r = await say(sessionId, '1'.repeat(2500));
    assert.equal(r.status, 413);
    assert.deepEqual(r.body, { error: 'message_too_long' });
    const phones = await say(sessionId, '+966 50 000 0042 '.repeat(160));
    assert.equal(phones.status, 413, 'numbers pasted end to end');
    assert.equal(ai.calls.length, 0, 'no model call');
    assert.equal(app.store.getSession(sessionId).turns, 0, 'no turn counted');
    assert.equal(app.team.getSetting('brain_usd_month'), '', 'nothing counted');
    assert.equal((await say(sessionId, '   ')).status, 400, 'an empty message is still a bad request');
    assert.equal((await say(sessionId, 'hello')).status, 200, 'the session still works');
  });
});

/* ---------------- the transcript ---------------- */

test('switch on: /v1/chat/end writes the chat to chats.jsonl once (engine brain, the transcript), with no Retell call', async () => {
  const brain = createFakeBrain({ turns: [() => brainReply('Which district?')] });
  await withWeb({ brain }, async ({ open, say, call, chats, retell }) => {
    const { sessionId } = await open({ locale: 'en', page: `/properties/${LISTING.slug}/` });
    await say(sessionId, 'Do you have villas?');
    assert.deepEqual(chats(), [], 'nothing before the end');
    assert.deepEqual(await (await call('/v1/chat/end', { sessionId })).json(), { ok: true });
    assert.deepEqual(await (await call('/v1/chat/end', { sessionId })).json(), { ok: true });
    const lines = chats();
    assert.equal(lines.length, 1, 'never two');
    const [line] = lines;
    assert.equal(line.engine, 'brain');
    assert.equal(line.sessionId, sessionId);
    assert.equal(line.chatId, `web:${sessionId}`);
    assert.equal(line.locale, 'en');
    assert.equal(line.turns, 1);
    assert.equal(line.leadCaptured, false);
    assert.equal(line.page, `/properties/${LISTING.slug}/`);
    assert.equal(line.end, 'end');
    assert.equal(line.transcript, "Agent: Hello, I'm Bona's AI assistant. How can I help you today?\nUser: Do you have villas?\nAgent: Which district?");
    assert.deepEqual(retell.calls, []);
    assert.equal((await say(sessionId, 'still there?')).status, 404, 'the session is gone');
  });
});

test('switch on: a session that expires writes its line too (on the sweep), once; a long transcript is clipped to 20,000 characters', async () => {
  const brain = createFakeBrain({ turns: Array.from({ length: 3 }, () => () => brainReply('x'.repeat(9_000))) });
  await withWeb({ brain }, async ({ app, open, say, chats, advance }) => {
    const { sessionId } = await open();
    for (let i = 0; i < 3; i += 1) await say(sessionId, `question ${i}`);
    advance(TTL_MS + 1);
    await app.ticks.sweep();
    await app.ticks.sweep();
    const lines = chats();
    assert.equal(lines.length, 1);
    assert.equal(lines[0].end, 'expired');
    assert.equal(lines[0].turns, 3);
    assert.equal(lines[0].transcript.length, 20_000);
    assert.equal(app.store.getSession(sessionId), null);
  });
});

/* ---------------- alerts and /health ---------------- */

test('switch on: the brain counts as in use, so its outage alert reaches the owner (note and push), not just the journal', async () => {
  const AUTH = { status: 401, json: { error: { code: 'invalid_api_key' } } };
  for (const on of [false, true]) {
    await withWeb({ on, realBrain: true, openai: [AUTH] }, async ({ app, logs }) => {
      const sink = [];
      const pushed = [];
      const alert = app.notes.alert;
      app.notes.alert = (code, meta) => { sink.push(code); return alert(code, meta); };
      const owners = app.alerts.notifyOwners;
      app.alerts.notifyOwners = (x) => { pushed.push(x?.reason ?? null); return owners(x); };
      await app.ticks.brainProbe();
      await app.alerts.flush();
      if (on) {
        assert.deepEqual(sink, ['brain_out'], 'the owner note');
        assert.deepEqual(pushed, ['brain'], 'the push');
      } else {
        assert.deepEqual(sink, [], 'off: quiet, as on main');
        assert.deepEqual(pushed, []);
        assert.ok(logs.some((e) => e.evt === 'brain.alert_quiet'));
      }
    });
  }
});

test('/health has the same shape with the switch on and off', async () => {
  const shape = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape(v[k])])) : typeof v);
  const read = async (on) => {
    let out;
    await withWeb({ on }, async ({ call }) => { out = shape(await (await call('/health')).json()); });
    return out;
  };
  assert.deepEqual(await read(true), await read(false));
});
