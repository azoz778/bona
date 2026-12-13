/**
 * The website voice call's route `call` (12 Dec 2026, docs/superpowers/plans/2026-12-12-web-voice-call.md Task 3): its
 * prompt section, its five tools in the Realtime API's flat form, and the session body sent with
 * POST /v1/realtime/calls. The other routes' prompts are pinned in brain.test.mjs and must not move.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_SCHEMAS, ROUTE_TOOLS, routeToolNames } from '../lib/brain/tool-schemas.mjs';
import { loadPrompts, systemPrompt, CHANNEL_SECTIONS, CHANNEL_NAMES } from '../lib/brain/prompt.mjs';
import { identity } from '../lib/persona.mjs';
import { loadConfig } from '../lib/config.mjs';
import { callTools, callSession, GREETING, TURN_DETECTION, WRAP_UP } from '../lib/webcall-session.mjs';

const FIVE = ['search_properties', 'show_property', 'listing_details', 'search_units', 'create_lead'];
const { assistant } = loadPrompts();
const render = (route, language = 'en') => systemPrompt({ template: assistant, route, siteFacts: `SITE-FACTS-${language}`, identity: identity() });

test('route call: the website chat\'s five tools, its own channel section and name', () => {
  assert.deepEqual(routeToolNames('call'), FIVE);
  assert.ok(Object.isFrozen(ROUTE_TOOLS.call));
  assert.equal(CHANNEL_SECTIONS.call, 'On a website voice call');
  assert.equal(CHANNEL_NAMES.call, "a voice call on Bona's website");
});

test('systemPrompt(call) holds the voice section only (not the website chat\'s, not WhatsApp\'s), in both languages', () => {
  for (const language of ['en', 'ar']) {
    const call = render('call', language);
    assert.equal(typeof call, 'string', language);
    assert.ok(call.includes('## On a website voice call'), language);
    assert.equal(call.includes('## On the website\n'), false, 'the chat panel section is dropped');
    assert.equal(call.includes('## On WhatsApp'), false);
    assert.equal(call.includes('[[navigate:'), false, 'no panel markers on a call');
    assert.ok(call.trimEnd().endsWith(`SITE-FACTS-${language}`));
    assert.equal(call.includes('{{'), false);
    for (const s of [
      'speaking aloud', 'live voice call', 'one question at a time', 'Never read out a link',
      'exactly five tools: search_properties, show_property, listing_details, search_units and create_lead',
      'Call show_property every time you name a home', 'read the number back once', 'call create_lead',
      'viewing_requested true', 'no_match true', 'A viewing request is not a booking', 'at most five minutes',
      'WhatsApp +966 57 626 7694', 'Sunday to Thursday, 10:00–19:00', 'السعر عند الطلب',
    ]) assert.ok(call.includes(s), `${language}: missing ${s}`);
  }
  // The voice section never reaches the other routes.
  for (const route of ['wa', 'mail', 'web']) {
    const other = render(route);
    if (other === null) continue;
    assert.equal(other.includes('On a website voice call'), false, route);
    assert.equal(other.includes('speaking aloud'), false, route);
  }
});

test('callTools(): five flat Realtime functions; create_lead gains a spoken phone, the others are the chat\'s schemas', () => {
  const tools = callTools();
  assert.deepEqual(tools.map((t) => t.name), FIVE);
  for (const t of tools) {
    assert.deepEqual(Object.keys(t).sort(), ['description', 'name', 'parameters', 'type'], t.name);
    assert.equal(t.type, 'function');
    assert.equal(typeof t.description, 'string');
    assert.equal(t.parameters.type, 'object');
    if (t.name !== 'create_lead') {
      assert.deepEqual(t.parameters, TOOL_SCHEMAS[t.name].parameters, t.name);
      assert.equal(t.description, TOOL_SCHEMAS[t.name].description, t.name);
    }
  }
  const lead = tools.find((t) => t.name === 'create_lead');
  assert.equal(lead.parameters.properties.phone.type, 'string');
  assert.match(lead.parameters.properties.phone.description, /read/i);
  assert.match(lead.description, /Read a phone number back once/);
  assert.doesNotMatch(lead.description, /\[phone\]/, 'the chat\'s masking does not apply to a call');
  assert.equal('phone' in TOOL_SCHEMAS.create_lead.parameters.properties, false, 'the chat\'s schema is not mutated');
  assert.deepEqual(lead.parameters.required, TOOL_SCHEMAS.create_lead.parameters.required);
});

test('callSession(): model, voice and effort from the config; nobody heard during the greeting, then server VAD answers at once; transcription for the record', () => {
  const cfg = loadConfig({ env: { BONA_WEB_CALL: '1' }, ids: {} });
  const s = callSession({ cfg, instructions: 'PROMPT', locale: 'en' });
  assert.equal(s.type, 'realtime');
  assert.equal(s.model, 'gpt-realtime-2.1');
  assert.deepEqual(s.output_modalities, ['audio']);
  assert.equal(s.instructions, 'PROMPT');
  assert.deepEqual(s.reasoning, { effort: 'none' });
  assert.deepEqual(s.audio.output, { voice: 'marin' });
  assert.deepEqual(s.audio.input.transcription, { model: 'gpt-4o-transcribe' });
  // Off while the greeting plays (13 Dec 2026: room noise cut it off); lib/webcall.mjs turns TURN_DETECTION on after it.
  assert.equal(s.audio.input.turn_detection, null);
  assert.deepEqual(TURN_DETECTION, {
    type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500, create_response: true, interrupt_response: true,
  });
  assert.deepEqual(s.tools, callTools());
  assert.equal(s.tool_choice, 'auto');
  const ar = callSession({ cfg, instructions: 'PROMPT', locale: 'ar' });
  assert.deepEqual(ar.audio.input.transcription, { model: 'gpt-4o-transcribe', language: 'ar' });
  const tuned = callSession({ cfg: { ...cfg, webCallModel: 'gpt-realtime-3', webCallVoice: 'cedar', webCallEffort: 'low' }, instructions: 'P', locale: 'en' });
  assert.deepEqual([tuned.model, tuned.audio.output.voice, tuned.reasoning.effort], ['gpt-realtime-3', 'cedar', 'low']);
  assert.equal('reasoning' in callSession({ cfg: { ...cfg, webCallEffort: '' }, instructions: 'P', locale: 'en' }), false);
  // No secret travels in the session: it is built from the config only, which never holds an AI key.
  const json = JSON.stringify(s);
  assert.doesNotMatch(json, /sk-|api[_-]?key|Bearer|Authorization/i);
});

test('the greeting (both languages) and the wrap-up line say what the design asks', () => {
  assert.match(GREETING.en, /Bona's AI assistant/);
  assert.match(GREETING.en, /text record/);
  assert.match(GREETING.ar, /بونا/);
  assert.match(GREETING.ar, /نصّ مكتوب/);
  assert.ok(Object.isFrozen(GREETING));
  assert.match(WRAP_UP, /30 seconds/);
  assert.match(WRAP_UP, /create_lead/);
  assert.match(WRAP_UP, /goodbye/);
});
