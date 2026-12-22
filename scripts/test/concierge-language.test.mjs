// A language switch must keep the live website chat (audit finding bona.u26.ar.1). Until 22 Dec 2026 the chat was saved
// once per page language (sessionStorage bona.chat.en / bona.chat.ar) and every page put its own language's copy over
// the chat in memory. English -> Arabic -> back to English (the header's switch, Back, or the assistant opening an /ar/
// page for an Arabic writer) brought the older English copy back: the turns made on the Arabic pages were gone from
// the panel, and an English copy older than two hours ended the live chat. Now there is one saved chat for the tab
// (bona.chat); a copy the build before left under a language key is read one last time, and the newest copy wins.
// These tests run the real controller (client.ts) in the small browser of concierge-harness.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startChat } from './concierge-harness.mjs';

const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 11, 22, 9, 0, 0);
const GREETING = { sessionId: 's1', greeting: 'Hello, how can I help?' };
const chatKeys = (chat) => [...chat.storage.keys()].filter((k) => k.startsWith('bona.chat')).sort();
/** A saved chat as client.ts writes it (StoredChat). */
const copy = (savedAt, items, sessionId = 's1') => JSON.stringify({ v: 1, savedAt, sessionId, items, greeted: true, quickUsed: true });
const agent = (text) => ({ t: 'agent', text });
const user = (text) => ({ t: 'user', text });

/** English page: the greeting, an Arabic question and its answer (the assistant then moves such a visitor to /ar/). */
async function englishStart(t) {
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  const chat = await startChat({ locale: 'en', pathname: '/' });
  chat.open();
  await chat.answer(GREETING);
  chat.say('أبغى فيلا في أبحر الشمالية');
  await chat.answer({ messages: [{ text: 'تفضل، هذه بيوتنا' }] });
  return chat;
}
const FIRST = ['agent: Hello, how can I help?', 'user: أبغى فيلا في أبحر الشمالية', 'agent: تفضل، هذه بيوتنا'];
const LIVE = [...FIRST, 'user: ميزانيتي ٣ مليون، رقمي ٠٥٥١٢٣٤٥٦٧', 'agent: تمام'];

test('English -> Arabic -> back to English: the turns made on the Arabic pages are still in the panel', async (t) => {
  const chat = await englishStart(t);

  t.mock.timers.setTime(T0 + 1 * MIN);
  chat.goTo({ locale: 'ar', pathname: '/ar/properties/houses/' });
  assert.deepEqual(chat.log(), FIRST, 'the chat came along to the Arabic page');
  chat.say('ميزانيتي ٣ مليون، رقمي ٠٥٥١٢٣٤٥٦٧');
  await chat.answer({ messages: [{ text: 'تمام' }] });
  assert.deepEqual(chat.log(), LIVE);

  t.mock.timers.setTime(T0 + 2 * MIN);
  chat.goTo({ locale: 'en', pathname: '/' });
  assert.deepEqual(chat.log(), LIVE, 'back on the English page nothing is missing');
  assert.deepEqual(chatKeys(chat), ['bona.chat'], 'one saved chat, not one per language');

  chat.say('Thank you');
  const sent = chat.waiting();
  assert.deepEqual(sent.map((c) => c.path), ['/v1/chat/message'], 'no second session was opened');
  assert.equal(sent[0].body.sessionId, 's1', 'the same conversation goes on');
});

test('an English copy older than two hours does not end the chat that went on in Arabic', async (t) => {
  const chat = await englishStart(t);

  t.mock.timers.setTime(T0 + 110 * MIN);
  chat.goTo({ locale: 'ar', pathname: '/ar/properties/houses/' });
  chat.say('ميزانيتي ٣ مليون، رقمي ٠٥٥١٢٣٤٥٦٧');
  await chat.answer({ messages: [{ text: 'تمام' }] });

  // 2 h 05 min after the last English turn, 15 min after the last Arabic one.
  t.mock.timers.setTime(T0 + 125 * MIN);
  chat.goTo({ locale: 'en', pathname: '/' });
  assert.deepEqual(chat.log(), LIVE, 'the live chat is kept');
  assert.deepEqual(chat.waiting(), [], 'and no new session is asked for');
  assert.equal(chat.api.calls.filter((c) => c.path === '/v1/chat/session').length, 1);
});

test('as before: two hours without a message end the chat at the next page', async (t) => {
  const chat = await englishStart(t);
  t.mock.timers.setTime(T0 + 121 * MIN);
  chat.goTo({ locale: 'en', pathname: '/properties/' });
  assert.deepEqual(chat.log(), [], 'the old chat is not shown again');
  assert.deepEqual(chatKeys(chat), [], 'and its saved copy is erased');
  assert.deepEqual(chat.waiting().map((c) => c.path), ['/v1/chat/session'], 'the open panel asks for a new greeting');
});

test('the two hours also count when the next page is in the other language', async (t) => {
  const chat = await englishStart(t);
  t.mock.timers.setTime(T0 + 121 * MIN);
  chat.goTo({ locale: 'ar', pathname: '/ar/' });
  assert.deepEqual(chat.log(), []);
  assert.deepEqual(chatKeys(chat), []);
  assert.deepEqual(chat.waiting().map((c) => c.path), ['/v1/chat/session']);
});

test('a full reload brings the chat back from the one key, without what this build cannot render (QA drill 8)', async (t) => {
  const first = await englishStart(t);
  const saved = first.saved('bona.chat');
  assert.equal(saved.savedAt, T0);
  saved.items.push({ t: 'card', card: { id: 7 } }, { t: 'unknown', text: 'x' });
  first.storage.set('bona.chat', JSON.stringify(saved));

  t.mock.timers.setTime(T0 + 5 * MIN);
  const again = await startChat({ locale: 'ar', pathname: '/ar/', storage: first.storage });
  assert.deepEqual(again.log(), FIRST, 'restored on a page of the other language too');
  assert.equal(again.api.calls.length, 0, 'no new session: the saved one goes on');
  again.say('Thank you');
  assert.equal(again.waiting()[0].body.sessionId, 's1');
});

test('copies the build before left under the language keys: the newer one is restored, both are erased', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  const older = [agent('Hello'), user('A villa in Obhur')];
  const newer = [...older, agent('We have two.'), user('My budget is 3 million')];
  const storage = new Map([['bona.chat.en', copy(T0 - 10 * MIN, older)], ['bona.chat.ar', copy(T0 - 1 * MIN, newer)]]);

  const chat = await startChat({ locale: 'en', pathname: '/', storage });
  assert.deepEqual(chat.log(), ['agent: Hello', 'user: A villa in Obhur', 'agent: We have two.', 'user: My budget is 3 million']);
  assert.deepEqual(chatKeys(chat), ['bona.chat'], 'moved to the one key, the two old copies are gone');
  assert.equal(chat.saved('bona.chat').savedAt, T0 - 1 * MIN, 'moved as it was: its two hours still run from its last save');
});

test('an older English copy does not replace the live chat of the Arabic pages', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  const chat = await startChat({ locale: 'ar', pathname: '/ar/' });
  chat.open();
  await chat.answer(GREETING);
  chat.say('ميزانيتي ٣ مليون');
  await chat.answer({ messages: [{ text: 'تمام' }] });
  const live = ['agent: Hello, how can I help?', 'user: ميزانيتي ٣ مليون', 'agent: تمام'];
  // A page of the build before left an older English copy in this tab.
  chat.storage.set('bona.chat.en', copy(T0 - 30 * MIN, [agent('An older greeting')], 's0'));

  t.mock.timers.setTime(T0 + 1 * MIN);
  chat.goTo({ locale: 'en', pathname: '/' });
  assert.deepEqual(chat.log(), live);
  assert.deepEqual(chatKeys(chat), ['bona.chat'], 'the older copy is erased');
  assert.equal(chat.saved('bona.chat').sessionId, 's1');
});

test('a copy under a language key that is newer than the saved chat wins (the old build ran again in this tab)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  const storage = new Map([
    ['bona.chat', copy(T0 - 20 * MIN, [agent('Hello')])],
    ['bona.chat.ar', copy(T0 - 2 * MIN, [agent('Hello'), user('مرحبا')])],
  ]);
  const chat = await startChat({ locale: 'en', pathname: '/', storage });
  assert.deepEqual(chat.log(), ['agent: Hello', 'user: مرحبا']);
  assert.deepEqual(chatKeys(chat), ['bona.chat']);
  assert.equal(chat.saved('bona.chat').savedAt, T0 - 2 * MIN);
});

test('"New conversation" erases the saved chat and any old copy, and ends the session', async (t) => {
  const chat = await englishStart(t);
  chat.storage.set('bona.chat.ar', copy(T0 - 5 * MIN, [agent('An older greeting')], 's0'));
  chat.newConversation();
  assert.deepEqual(chatKeys(chat), [], 'nothing of the chat is left in sessionStorage');
  assert.deepEqual(chat.log(), []);
  assert.deepEqual(chat.api.beacons, [{ path: '/v1/chat/end', body: { sessionId: 's1' } }]);
  assert.deepEqual(chat.waiting().map((c) => c.path), ['/v1/chat/session'], 'a new greeting is on its way');
});
