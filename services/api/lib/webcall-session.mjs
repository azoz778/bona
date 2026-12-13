/**
 * The website voice call's session (route `call`; docs/superpowers/specs/2026-12-12-web-voice-call-design.md §3): the
 * body sent with POST https://api.openai.com/v1/realtime/calls and the five tools in the Realtime API's flat function
 * form. Model, voice and effort come from the config (defaults = the phone line's). No key is ever part of it: the key
 * travels only in the Authorization header lib/webcall.mjs sets.
 */
import { TOOL_SCHEMAS, routeToolNames } from './brain/tool-schemas.mjs';

/** create_lead on a voice call: the visitor says the number, the model passes it (the website chat's masking does not apply). */
const CALL_LEAD_DESCRIPTION = 'Register the visitor as an enquiry for Bona. Call it once you have their name or phone number, or when they ask for a viewing, a call back or a person. Read a phone number back once before you save it.';

/** The five tools of route `call`, in the Realtime API's flat function form. */
export function callTools() {
  return routeToolNames('call').map((name) => {
    const s = TOOL_SCHEMAS[name];
    if (name !== 'create_lead') return { type: 'function', name, description: s.description, parameters: s.parameters };
    return {
      type: 'function', name, description: CALL_LEAD_DESCRIPTION, parameters: {
        ...s.parameters,
        properties: { ...s.parameters.properties, phone: { type: 'string', description: 'The phone number the visitor said, digits as said, confirmed by reading it back.' } },
      },
    };
  });
}

/**
 * Listening once the greeting has played: server VAD; unlike the phone line, the model answers as soon as the visitor
 * stops speaking.
 */
export const TURN_DETECTION = Object.freeze({
  type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500, create_response: true, interrupt_response: true,
});

/** The session sent with POST /v1/realtime/calls. */
export function callSession({ cfg, instructions, locale }) {
  return {
    type: 'realtime', model: cfg.webCallModel, output_modalities: ['audio'], instructions,
    ...(cfg.webCallEffort ? { reasoning: { effort: cfg.webCallEffort } } : {}),
    audio: {
      input: {
        // For the text record only (calls.jsonl); the model hears the audio itself.
        transcription: { model: 'gpt-4o-transcribe', ...(locale === 'ar' ? { language: 'ar' } : {}) },
        // Nobody is heard during the greeting (13 Dec 2026: room noise cut it off, and on a WebRTC call even
        // interrupt_response false still clears the playing audio when speech starts). lib/webcall.mjs turns
        // TURN_DETECTION on once the greeting has played.
        turn_detection: null,
      },
      output: { voice: cfg.webCallVoice },
    },
    tools: callTools(), tool_choice: 'auto',
  };
}

/**
 * The call's language, added at the end of the instructions (live test 12 Dec 2026: an English visitor on the English
 * site asked in English and, after a search whose rows carry both price_en and price_ar, got the answer in Arabic).
 */
export const LANGUAGE_LINE = Object.freeze({
  en: 'This call: the visitor opened the English site. Speak English from your first word, and quote price_en; switch to Arabic only after the visitor speaks Arabic.',
  ar: 'This call: the visitor opened the Arabic site. Speak Arabic (everyday Jeddah Hijazi) from your first word, and quote price_ar; switch to English only after the visitor speaks English.',
});

/** The first thing the AI says (sent on the sideband as soon as it opens), in the page's language. */
export const GREETING = Object.freeze({
  en: "Greet the visitor in one or two short English sentences: you are Bona's AI assistant, a text record of this call is kept, and ask how you can help.",
  ar: 'رحّبي بالزائر بجملة أو جملتين قصيرتين باللهجة الحجازية: أنتِ مساعدة بونا الذكية، ونحتفظ بنصّ مكتوب لهذه المكالمة، واسأليه كيف تقدرين تساعدينه.',
});

/** Sent 30 s before the hang-up. */
export const WRAP_UP = 'The call ends in 30 seconds. If you learned new details, save them now with create_lead, then say a short, warm goodbye in the visitor\'s language.';
