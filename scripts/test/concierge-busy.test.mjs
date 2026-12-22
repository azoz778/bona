// The website chat must not lose what the visitor typed while the assistant is busy (audit findings bona.u24.cor.1 and
// bona.u26.ops.1). Until 22 Dec 2026 the submit handler emptied the text box and then called send(), and send() took
// nothing while the greeting or a reply was on its way: the text (a phone number, a budget) was gone, with no bubble
// and no error. The Send button is disabled during that time, but Enter goes through requestSubmit() and is not. A
// quick-reply chip tapped at that time was marked used and never came back.
// These tests run the real controller (client.ts) in the small browser of concierge-harness.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { CHIP_TEXT, HIDDEN_AT_FIRST, HOOKS, startChat } from './concierge-harness.mjs';

const GREETING = { sessionId: 's1', greeting: 'Hello, how can I help?' };

test('the fake panel has the hooks of the real one (Concierge.astro)', () => {
  const markup = fs.readFileSync(new URL('../../src/components/concierge/Concierge.astro', import.meta.url), 'utf8');
  for (const name of HOOKS) assert.match(markup, new RegExp(`\\bdata-cg-${name}\\b`), `data-cg-${name}`);
  for (const name of HIDDEN_AT_FIRST) assert.match(markup, new RegExp(`\\bdata-cg-${name} hidden\\b`), `data-cg-${name} starts hidden`);
  assert.match(markup, /data-cg-quick-btn data-text=/);
  assert.match(markup, /data-cg-pane="chat"/);
});

test('a message typed while the greeting is loading stays in the text box, and the next Enter sends it', async () => {
  const chat = await startChat();
  chat.open();
  assert.deepEqual(chat.waiting().map((c) => c.path), ['/v1/chat/session'], 'the greeting is on its way');

  chat.say('My number is 0551234567');
  assert.equal(chat.input.value, 'My number is 0551234567', 'the text is still in the box');
  assert.deepEqual(chat.log(), [], 'no bubble: nothing was sent');
  assert.equal(chat.api.calls.length, 1, 'no request went out');

  await chat.answer(GREETING);
  chat.enter();
  assert.equal(chat.input.value, '', 'taken: the box is empty');
  assert.deepEqual(chat.log(), ['agent: Hello, how can I help?', 'user: My number is 0551234567']);
  const sent = chat.waiting();
  assert.deepEqual(sent.map((c) => c.path), ['/v1/chat/message']);
  assert.equal(sent[0].body.text, 'My number is 0551234567');
  assert.equal(sent[0].body.sessionId, 's1');
});

test('a follow-up typed while the reply is on its way stays in the text box, and is sent after the reply', async () => {
  const chat = await startChat();
  chat.open();
  await chat.answer(GREETING);

  chat.say('A villa in Obhur');
  assert.equal(chat.input.value, '', 'the first message is taken');
  assert.equal(chat.sendButton.disabled, true, 'the Send button is off while the assistant types');
  assert.equal(chat.input.disabled, false, 'the text box is not: the visitor can go on typing');

  chat.say('My budget is 3 million');
  assert.equal(chat.input.value, 'My budget is 3 million', 'the follow-up is still in the box');
  assert.deepEqual(chat.log(), ['agent: Hello, how can I help?', 'user: A villa in Obhur'], 'and not shown as sent');
  assert.equal(chat.api.calls.filter((c) => c.path === '/v1/chat/message').length, 1, 'one message went out, not two');

  await chat.answer({ messages: [{ text: 'We have two.' }] });
  chat.enter();
  assert.equal(chat.input.value, '');
  assert.deepEqual(chat.log(), ['agent: Hello, how can I help?', 'user: A villa in Obhur', 'agent: We have two.', 'user: My budget is 3 million']);
  assert.equal(chat.waiting()[0].body.text, 'My budget is 3 million');
});

test('a quick-reply chip tapped while the greeting is loading is not used up', async () => {
  const chat = await startChat();
  chat.open();
  chat.tapChip();
  assert.equal(chat.api.calls.length, 1, 'nothing was sent: the greeting is still on its way');

  await chat.answer(GREETING);
  assert.equal(chat.quick.hidden, false, 'the chips are offered with the greeting');
  assert.deepEqual(chat.savedChats().map((c) => c.quickUsed), [false], 'and not saved as used');

  chat.tapChip();
  assert.equal(chat.quick.hidden, true, 'a chip that is taken hides the chips, as before');
  assert.deepEqual(chat.log(), ['agent: Hello, how can I help?', `user: ${CHIP_TEXT.en}`]);
  assert.equal(chat.waiting()[0].body.text, CHIP_TEXT.en);
});

test('as before: the text box is disabled while the API cannot be reached, and Try again brings it back', async () => {
  const chat = await startChat();
  chat.open();
  await chat.fail();
  assert.equal(chat.input.disabled, true);
  assert.equal(chat.sendButton.disabled, true);

  chat.retry();
  assert.equal(chat.input.disabled, false);
  await chat.answer(GREETING);
  assert.deepEqual(chat.log(), ['agent: Hello, how can I help?']);
  chat.say('Hello');
  assert.equal(chat.input.value, '');
  assert.equal(chat.waiting()[0].body.text, 'Hello');
});
