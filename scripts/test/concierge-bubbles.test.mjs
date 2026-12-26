// What a chat bubble shows, and how often (audit findings bona.u26.ar.3 and bona.u24.cor.3).
// - The assistant answers in the visitor's language, so Arabic stands on the English pages and English on the Arabic
//   ones. Until Dec 2026 a bubble had only the page's direction: the question mark and any Latin code went to the wrong
//   side ("؟ BONA-012 كم سعر").
// - "Try again" sent the last message through send(), which wrote it into the chat a second time.
// These tests run the real controller (client.ts) and the real bubble builder (render.ts) in concierge-harness.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startChat } from './concierge-harness.mjs';

const GREETING = { sessionId: 's1', greeting: 'Hello, how can I help?' };
const { bubble } = await import('../../src/components/concierge/render.ts');

/** The direction of every line of a bubble. */
async function dirs(text) {
  await startChat(); // the fake document that bubble() builds on
  return bubble('agent', text, 'Bona').children.find((c) => c.className === 'cg-bubble').children.map((p) => p.dir);
}

test('a bubble line takes its direction from its own text, not from the page', async () => {
  assert.deepEqual(await dirs('كم سعر BONA-012؟'), ['rtl']);
  assert.deepEqual(await dirs('Can I visit tomorrow?'), ['auto']);
  assert.deepEqual(await dirs('+966 50 000 0000'), ['auto']);
});

test('an Arabic message that starts with a Latin code or name is still right to left', async () => {
  // dir="auto" alone takes the first letter: on /ar/ these lines were right before, and would have turned round.
  assert.deepEqual(await dirs('BONA-W014 في أبحر، تبغى التفاصيل؟'), ['rtl']);
  assert.deepEqual(await dirs('Perla Apartments في حي الياقوت'), ['rtl']);
  assert.deepEqual(await dirs('عندنا مشروعان:\nBONA-W014: من 950,000 ريال\nPerla Apartments Al Yaqoot North في جدة\nBONA-W030'),
    ['rtl', 'rtl', 'rtl', 'auto'], 'every line with Arabic in an Arabic message; a line without Arabic reads by itself');
});

test('an English message that names something in Arabic stays left to right', async () => {
  assert.deepEqual(await dirs('The district is called الياقوت in Arabic.'), ['auto']);
});

test('Try again sends the message again and shows it once', async () => {
  const chat = await startChat();
  chat.open();
  await chat.answer(GREETING);
  chat.say('A villa in Obhur');
  await chat.fail();
  assert.deepEqual(chat.log(), ['agent: Hello, how can I help?', 'user: A villa in Obhur']);

  chat.retry();
  assert.deepEqual(chat.log(), ['agent: Hello, how can I help?', 'user: A villa in Obhur'], 'no second bubble');
  assert.deepEqual(chat.waiting().map((c) => [c.path, c.body.text]), [['/v1/chat/message', 'A villa in Obhur']], 'and it goes out again');

  await chat.fail();
  chat.retry();
  await chat.answer({ messages: [{ text: 'We have two.' }] });
  const shown = ['agent: Hello, how can I help?', 'user: A villa in Obhur', 'agent: We have two.'];
  assert.deepEqual(chat.log(), shown, 'the same after a second failure, with the reply under it');
  assert.deepEqual(chat.savedChats()[0].items.map((i) => i.t), ['agent', 'user', 'agent'], 'and saved once');

  chat.say('A villa in Obhur');
  assert.deepEqual(chat.log(), [...shown, 'user: A villa in Obhur'], 'the same words typed again are a new message');
});
