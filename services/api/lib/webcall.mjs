/**
 * The website voice call (docs/superpowers/specs/2026-12-12-web-voice-call-design.md §2-§3): one job, run the calls.
 *
 * The browser sends its WebRTC offer; the API creates the call at OpenAI with Bona's key
 * (POST /v1/realtime/calls, multipart `sdp` + `session`), returns the SDP answer and joins the call on a server-side
 * "sideband" WebSocket (wss://api.openai.com/v1/realtime?call_id=...). The browser opens no data channel: the greeting,
 * the tools, the 4:30 wrap-up and the 5:00 hang-up all run here. The key never leaves this module except in the
 * Authorization header of those requests: never in an answer, a record or a log line.
 *
 * Limits: the switch (cfg.webCall), a full call must fit in the day's minutes (lib/webcall-minutes.mjs), at most
 * cfg.webCallMaxLive calls at once (starts still waiting on OpenAI count), each at most cfg.webCallMaxS seconds.
 * The browser's peer connection does not notice a hang-up, so end() marks the store's call `ended`, which the page
 * reads from GET /v1/call/<id>/context. Every dependency is injected (index.mjs passes the real ones; tests fakes).
 */
import { appendJsonl } from './leads.mjs';
import { minimise } from './brain/minimise.mjs';
import { routeToolNames } from './brain/tool-schemas.mjs';
import { WEBCALL_SOURCE } from './tools.mjs';
import { callSession, GREETING, LANGUAGE_LINE, TURN_DETECTION, WRAP_UP } from './webcall-session.mjs';

export const OPENAI_CALLS_URL = 'https://api.openai.com/v1/realtime/calls';
export const SIDEBAND_URL = (callId) => `wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(callId)}`;
const hangupUrl = (callId) => `${OPENAI_CALLS_URL}/${encodeURIComponent(callId)}/hangup`;

export const START_TIMEOUT_MS = 15_000;
export const HANGUP_TIMEOUT_MS = 5_000;
/** A hang-up that failed (not a 404) is tried once more after this long (review r1 #5). */
export const HANGUP_RETRY_MS = 2_000;
/** A tool that has not answered by then gets the neutral error output, so the model never waits for ever. */
export const TOOL_TIMEOUT_MS = 8_000;
/**
 * A call whose page has not asked GET /v1/call/<id>/context (every 2 s) for this long, and whose visitor has not spoken
 * in that time, is ended as `abandoned`: the tab closed or crashed without its end request, so the call stops costing
 * money and holding a slot (live test 12 Dec). The 5-minute cap stays either way.
 */
export const ABANDON_AFTER_MS = 60_000;
/**
 * The greeting plays with nobody heard (lib/webcall-session.mjs turn_detection null); listening starts when OpenAI says
 * its audio has played (output_audio_buffer.stopped), else when its length says it has, and at the latest this long
 * after the sideband opened, so a call is never left deaf.
 */
export const GREETING_MAX_MS = 15_000;
/**
 * A sideband that has not opened by then ends the call (Codex 153 r1 C3): the greeting, the tools and the 15 s greeting
 * guard all start at its open, and a stalled WebSocket upgrade only fails after undici's 300 s, so the call would sit
 * silent with listening off.
 */
export const SIDEBAND_OPEN_MS = 10_000;
/** Output audio is about 20 tokens a second (measured 13 Dec 2026: 120 tokens played in 6.0 s). */
const AUDIO_TOKEN_MS = 50;
const PLAYOUT_MARGIN_MS = 500;
export const MAX_OFFER_CHARS = 20_000;
export const TRANSCRIPT_MAX_CHARS = 8_000;
/** The wrap-up instruction goes this long before the hang-up. */
const WRAP_UP_BEFORE_S = 30;
const TOOL_UNAVAILABLE = '{"error":"unavailable"}';
const CALL_TOOLS = new Set(routeToolNames('call'));
const CALL_ID_RE = /\/v1\/realtime\/calls\/([A-Za-z0-9_-]{1,128})\/?$/;
const ATTR_KEYS = ['anon_id', 'session_id', 'ref', 'listing_id'];

/**
 * Realtime prices in $ per 1M tokens. Kept here, not in lib/brain/prices.mjs, so the brain's "dearest model" meter is
 * unchanged. An unknown model is priced as the default.
 */
export const REALTIME_PRICES = Object.freeze({
  'gpt-realtime-2.1': Object.freeze({ audioIn: 32, audioOut: 64, textIn: 4, textOut: 24, cached: 0.4 }),
});
const DEFAULT_PRICE_MODEL = 'gpt-realtime-2.1';

const count = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const short = (v, max = 64) => (typeof v === 'string' ? v.slice(0, max) : null);
const codeError = (code, message) => Object.assign(new Error(message), { code });

/** A digit: ASCII, Arabic-Indic (٠-٩) or Extended Arabic-Indic (۰-۹). */
const DIGIT = '[0-9\\u0660-\\u0669\\u06F0-\\u06F9]';
/** Three or more digits in a row, maybe split by spaces, dots, commas or hyphens: a number said in pieces. */
const DIGIT_RUN = new RegExp(`${DIGIT}(?:[\\s.,\\u060C-]*${DIGIT}){2,}`, 'g');
/**
 * The visitor's words in the record (review r1 #6): server VAD cuts a pause into separate items, so a phone number said
 * in groups ("050", "123", "4567") has no phone shape for minimise() in any one line. Every run of 3 or more digits is
 * masked as well.
 */
export const maskDigitRuns = (text) => String(text ?? '').replace(DIGIT_RUN, '[number]');

/**
 * Number words, English and Arabic (Hijazi and standard spellings, after arNorm), each one "piece" of a number said
 * aloud. Not hundred, thousand or million: a price said in words ("five million two hundred thousand") never makes a
 * run of three, and is no one's private data.
 */
const EN_NUMBER_WORDS = new Set([
  'zero', 'oh', 'o', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty',
  'fourty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'double', 'triple',
]);
const AR_NUMBER_WORDS = new Set([
  'صفر', 'زيرو', 'واحد', 'واحده', 'اثنين', 'اتنين', 'اثنان', 'ثنين', 'اثنا', 'ثلاث', 'ثلاثه', 'تلات', 'تلاته', 'اربع',
  'اربعه', 'خمس', 'خمسه', 'ست', 'سته', 'سبع', 'سبعه', 'ثمان', 'ثماني', 'ثمانيه', 'تمان', 'تماني', 'تمانيه', 'ثمنيه',
  'تمنيه', 'تسع', 'تسعه', 'عشر', 'عشره', 'حداشر', 'احدعش', 'اطناشر', 'اتناشر', 'تلطاشر', 'ثلطاشر', 'اربعطاشر',
  'خمسطاشر', 'ستاشر', 'سطاشر', 'سبعطاشر', 'تمنطاشر', 'ثمنطاشر', 'تسعطاشر', 'عشرين', 'عشرون', 'ثلاثين', 'تلاتين',
  'اربعين', 'خمسين', 'ستين', 'سبعين', 'ثمانين', 'تمانين', 'تسعين', 'دبل',
  // Standard -ون tens, and Najdi / Gulf forms (Codex 153 r1 C2, Claude r1 C1).
  'ثلاثون', 'تلاتون', 'اربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تمانون', 'تسعون', 'ثنتين', 'اثنتين', 'ثنتان',
  'اثنتان', 'اثنعش', 'ثلطعش', 'ثلاثطعش', 'اربعطعش', 'خمسطعش', 'ستطعش', 'سطعش', 'سبعطعش', 'ثمنطعش', 'تسعطعش',
]);
/** Arabic spelling folded: no tashkeel or tatweel; أ إ آ -> ا, ة -> ه, ى -> ي. */
const arNorm = (w) => w.replace(/[\u064B-\u0652\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
const ALL_DIGITS = new RegExp(`^${DIGIT}+$`);
/**
 * How many pieces of a number one word is: its digits, 1 for a number word (Arabic: also with و, "and"), 3 for a
 * [number] maskDigitRuns left (so "055 123 four five" goes whole), else 0.
 */
/** What follows the "o" of "o'clock" (straight or curly apostrophe), and no more letters or digits. */
const O_CLOCK = /^['\u2019]clock(?![\p{L}\p{M}\p{N}])/iu;
function numberPieces(word, before, after, rest = '') {
  if (word === 'number' && before === '[' && after === ']') return 3;
  if (ALL_DIGITS.test(word)) return word.length;
  const en = word.toLowerCase();
  // The "o" of a whole "o'clock" is no zero (Claude 153 r2 C2): "ten, eleven o'clock" keeps its words. Only that word:
  // an "O" before a closing quote ("five five O’") still counts (Codex r1 C1).
  if (en === 'o' && O_CLOCK.test(rest)) return 0;
  if (EN_NUMBER_WORDS.has(en)) return 1;
  const ar = arNorm(word);
  return AR_NUMBER_WORDS.has(ar) || (ar.length > 2 && ar.startsWith('و') && AR_NUMBER_WORDS.has(ar.slice(1))) ? 1 : 0;
}
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
/** What may stand between the pieces of one number: spaces and light punctuation, no other word. */
const NUMBER_GAP = /^[\s.,:;\/()\u060C\u061B\u2013\u2014\u2026-]*$/;
/**
 * A phone number said in words (review 148 r1 LOW, 13 Dec 2026): "zero five five one two three", "صفر خمسة خمسة",
 * "double five" or digits and words mixed. Three or more pieces in a row, with nothing but spaces or light
 * punctuation between them, become [number], as maskDigitRuns does for digits.
 */
export function maskNumberWords(text) {
  const src = String(text ?? '');
  const spans = [];
  let run = null;
  for (const m of src.matchAll(WORD)) {
    const wordEnd = m.index + m[0].length;
    // 8 UTF-16 units: the apostrophe, "clock", and the whole next character (one outside the BMP is two units; with
    // half of it the whole-word check of O_CLOCK saw no letter after "clock").
    const pieces = numberPieces(m[0], src[m.index - 1], src[wordEnd], src.slice(wordEnd, wordEnd + 8));
    // A [number] counts with its brackets.
    const marker = pieces === 3 && m[0] === 'number';
    const start = marker ? m.index - 1 : m.index;
    const end = m.index + m[0].length + (marker ? 1 : 0);
    if (pieces && run && NUMBER_GAP.test(src.slice(run.end, start))) {
      run.end = end;
      run.pieces += pieces;
      continue;
    }
    if (run && run.pieces >= 3) spans.push(run);
    run = pieces ? { start, end, pieces } : null;
  }
  if (run && run.pieces >= 3) spans.push(run);
  const parts = [];
  let at = 0;
  for (const r of spans) { parts.push(src.slice(at, r.start), '[number]'); at = r.end; }
  parts.push(src.slice(at));
  return parts.join('');
}

/** One `response.done` usage as token counts by kind; cached input is priced apart from the rest. */
function tokensOf(usage) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const inD = u.input_token_details && typeof u.input_token_details === 'object' ? u.input_token_details : null;
  const outD = u.output_token_details && typeof u.output_token_details === 'object' ? u.output_token_details : null;
  // No breakdown: all of it as audio, the dearer kind (an over-estimate, never an under-estimate).
  const textIn = inD ? count(inD.text_tokens) : 0;
  const audioIn = inD ? count(inD.audio_tokens) : count(u.input_tokens);
  const textOut = outD ? count(outD.text_tokens) : 0;
  const audioOut = outD ? count(outD.audio_tokens) : count(u.output_tokens);
  const cachedAll = inD ? count(inD.cached_tokens) : 0;
  const cd = inD?.cached_tokens_details && typeof inD.cached_tokens_details === 'object' ? inD.cached_tokens_details : null;
  // Without the cached breakdown the cached tokens come off the cheaper text input first (again the higher estimate).
  const cachedText = Math.min(cd ? count(cd.text_tokens) : cachedAll, textIn);
  const cachedAudio = Math.min(cd ? count(cd.audio_tokens) : cachedAll - cachedText, audioIn);
  return { textIn: textIn - cachedText, audioIn: audioIn - cachedAudio, cached: cachedText + cachedAudio, textOut, audioOut };
}

const addTokens = (a, b) => { for (const k of Object.keys(a)) a[k] += b[k]; return a; };
const zeroTokens = () => ({ textIn: 0, audioIn: 0, cached: 0, textOut: 0, audioOut: 0 });

function priceTokens(model, t) {
  const p = REALTIME_PRICES[model] ?? REALTIME_PRICES[DEFAULT_PRICE_MODEL];
  const usd = (t.textIn * p.textIn + t.audioIn * p.audioIn + t.cached * p.cached + t.textOut * p.textOut + t.audioOut * p.audioOut) / 1e6;
  return Math.round(usd * 1e4) / 1e4;
}

/** The $ cost of one Realtime `response.usage`, rounded to 4 decimals. */
export const costUsd = (model, usage) => priceTokens(model, tokensOf(usage));

/**
 * An audio-only offer with no data channel (the page opens none), within the size cap. An allow-list (review r1 #2):
 * exactly one media line, and it is `m=audio` followed by a space or a tab; no `sctp` or `webrtc-datachannel` text
 * anywhere, in any case. A data channel would let the page send its own events to the model.
 */
export function offerOk(sdp) {
  if (typeof sdp !== 'string' || !sdp || sdp.length > MAX_OFFER_CHARS) return false;
  if (/sctp|webrtc-datachannel/i.test(sdp)) return false;
  const media = sdp.split(/\r\n|\n|\r/).map((l) => l.trim()).filter((l) => /^m=/i.test(l));
  return media.length === 1 && /^m=audio[ \t]/.test(media[0]);
}

/**
 * @param {{ cfg: object, key: () => string|null, fetchImpl: Function, WebSocketImpl: Function, tools: { run: Function },
 *   store: object, minutes: object, instructions: (locale: string) => string|null, dataDir: string, now?: () => number,
 *   setTimer?: Function, clearTimer?: Function, log?: Function, switchedOn?: () => boolean }} deps
 *   switchedOn: the owner's Website AI chat switch (Team page; Stop everything turns it off): off, no new call starts. A
 *   call already running ends at its own limit (at most 5 minutes).
 */
export function createWebCalls({
  cfg, key, fetchImpl, WebSocketImpl, tools, store, minutes, instructions, dataDir, onRecord = null,
  now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, log = () => {}, switchedOn = () => true,
}) {
  const maxS = cfg.webCallMaxS ?? 300;
  const maxLive = cfg.webCallMaxLive ?? 3;
  const model = cfg.webCallModel ?? DEFAULT_PRICE_MODEL;
  /** callId -> the live call's state. It holds the key for the hang-up: never logged or serialised. */
  const calls = new Map();
  /** Starts waiting on OpenAI: they hold a reservation and a live slot. */
  let pending = 0;
  let holdN = 0;
  /** Set by endAll (shutdown): no call starts any more, and one whose OpenAI answer comes afterwards is hung up. */
  let closing = false;
  /** Starts still running (endAll waits for them, so none is left billing at OpenAI). */
  const inflight = new Set();

  const say = (e) => { try { log(e); } catch { /* a journal failure never breaks a call */ } };
  const keyNow = () => { try { return key() || null; } catch { return null; } };
  const timer = (fn, ms) => { const h = setTimer(fn, ms); h?.unref?.(); return h; };
  const live = () => calls.size + pending;
  /** The session's instructions for the page's language, or null (the brain not configured, a prompt that throws). */
  // The route prompt plus this call's language line (LANGUAGE_LINE): what the session gets and the tamper guard compares.
  const promptFor = (lang) => { try { const p = instructions(lang); return typeof p === 'string' && p ? `${p}\n\n${LANGUAGE_LINE[lang] ?? LANGUAGE_LINE.en}` : null; } catch { return null; } };

  function status() {
    if (cfg.webCall !== true) return { available: false, why: 'off' };
    if (closing) return { available: false, why: 'closing' };
    let on = false;
    try { on = switchedOn() === true; } catch { on = false; }
    if (!on) return { available: false, why: 'switched_off' };
    if (!keyNow()) return { available: false, why: 'no_key' };
    if (!promptFor('en')) return { available: false, why: 'no_prompt' };
    if (!minutes.canStart(maxS)) return { available: false, why: 'minutes' };
    if (live() >= maxLive) return { available: false, why: 'busy' };
    return { available: true };
  }

  /** One hang-up request: true when OpenAI ended the call or had already (404: the visitor left, the sideband closed). */
  async function hangUpOnce(callId, k, attempt) {
    try {
      const res = await fetchImpl(hangupUrl(callId), {
        method: 'POST', headers: { Authorization: `Bearer ${k}` }, signal: AbortSignal.timeout(HANGUP_TIMEOUT_MS),
      });
      if (res.ok || res.status === 404) return true;
      say({ level: 'warn', evt: 'webcall.hangup_failed', callId, attempt, status: res.status });
    } catch (err) {
      say({ level: 'warn', evt: 'webcall.hangup_failed', callId, attempt, error: short(err?.name) ?? 'error' });
    }
    return false;
  }

  /** Hang up at OpenAI; one retry after HANGUP_RETRY_MS on a failure. Never throws. */
  async function hangUp(callId, k) {
    if (await hangUpOnce(callId, k, 1)) return true;
    await new Promise((resolve) => { timer(resolve, HANGUP_RETRY_MS); });
    return hangUpOnce(callId, k, 2);
  }

  function send(call, obj) {
    if (call.ended || !call.ws || call.ws.readyState !== 1) return false;
    try { call.ws.send(JSON.stringify(obj)); return true; } catch { return false; }
  }

  function addLine(call, who, text) {
    if (typeof text !== 'string' || call.chars > TRANSCRIPT_MAX_CHARS) return;
    // Both speakers (review 148 r1): the AI reads the visitor's number back, in pieces minimise() does not see.
    const masked = maskNumberWords(maskDigitRuns(minimise(text)));
    const line = `${who}: ${masked.replace(/\s+/g, ' ').trim()}`;
    call.transcript.push(line);
    call.chars += line.length + 1;
  }

  /** One tool call's output string: the tool's JSON, or the neutral error (not one of the five, a throw, 8 s). */
  async function toolOutput(call, item) {
    const name = typeof item.name === 'string' ? item.name : '';
    if (!CALL_TOOLS.has(name)) {
      say({ level: 'warn', evt: 'webcall.tool_refused', callId: call.callId, tool: short(name) });
      return TOOL_UNAVAILABLE;
    }
    let args = {};
    try {
      const parsed = JSON.parse(typeof item.arguments === 'string' ? item.arguments : '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
    } catch { /* bad JSON from the model: no arguments */ }
    const envelope = { call: { call_id: call.callId, metadata: { ...call.attr, source: WEBCALL_SOURCE, locale: call.locale, page: call.page } }, args };
    let timeoutId = null;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => tools.run(name, envelope, { inProcess: true })),
        new Promise((_, reject) => { timeoutId = timer(() => reject(codeError('TIMEOUT', 'tool timeout')), TOOL_TIMEOUT_MS); }),
      ]);
      return typeof result === 'string' ? result : JSON.stringify(result ?? null);
    } catch (err) {
      say({ level: 'warn', evt: 'webcall.tool_failed', callId: call.callId, tool: name, why: err?.code === 'TIMEOUT' ? 'timeout' : 'error' });
      return TOOL_UNAVAILABLE;
    } finally {
      if (timeoutId !== null) clearTimer(timeoutId);
    }
  }

  /**
   * The model's response cycle (review r1 #4, #9). OpenAI refuses a response.create while a response is active, so the
   * call is busy while a response runs (response.created .. response.done), while one the API asked for has not
   * started yet, and while tools run. The tool calls of a response run only once it completed (a cancelled or
   * interrupted one may carry partial arguments); all their outputs go first, then ONE response.create.
   */
  const busy = (call) => call.responding || call.requested || call.toolsRunning > 0;
  function requestResponse(call, response = null) {
    if (send(call, response ? { type: 'response.create', response } : { type: 'response.create' })) call.requested = true;
  }
  /** The 4:30 wrap-up: at once when the call is idle, else right after the response that keeps it busy. */
  function wrapUp(call) {
    if (busy(call)) { call.wrapPending = true; return; }
    call.wrapPending = false;
    // A system item, not response-level instructions (review 148 r1 LOW 2): those replace the session prompt for one
    // response only, so after a create_lead in the wrap-up the next reply would no longer know the call is ending.
    send(call, { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: WRAP_UP }] } });
    requestResponse(call);
  }
  /** The call is free again: first the reply to tool outputs that had to wait, then a wrap-up that had to wait. */
  function flushPending(call) {
    if (busy(call)) return;
    if (call.replyPending) { call.replyPending = false; requestResponse(call); return; }
    if (call.wrapPending) wrapUp(call);
  }

  async function runTools(call, items) {
    call.toolsRunning += 1;
    try {
      const outputs = await Promise.all(items.map((item) => toolOutput(call, item)));
      items.forEach((item, i) => send(call, {
        type: 'conversation.item.create', item: { type: 'function_call_output', call_id: typeof item.call_id === 'string' ? item.call_id : '', output: outputs[i] },
      }));
    } finally {
      call.toolsRunning -= 1;
    }
    // The visitor spoke while the tools ran (a "hello?" during a slow create_lead) and server VAD started a response, or
    // other tools still run: OpenAI would refuse this response.create, and nobody would answer the outputs until the
    // visitor spoke again (review 148 #3). The reply goes once the call is free (flushPending).
    if (busy(call)) { call.replyPending = true; return; }
    call.replyPending = false;
    requestResponse(call);
  }

  function responseDone(call, response) {
    call.responding = false;
    addTokens(call.tokens, tokensOf(response?.usage));
    const items = response?.status === 'completed' && Array.isArray(response.output)
      ? response.output.filter((x) => x && typeof x === 'object' && x.type === 'function_call') : [];
    // The new tools' reply covers the outputs of earlier ones that waited too (they are in the conversation already).
    if (items.length) runTools(call, items).catch(() => {});
    else flushPending(call);
  }

  /**
   * The greeting is over: drop what the microphone caught meanwhile (room noise, or words said over the greeting, which
   * the greeting's own question asks again) and turn listening on. Once per call.
   */
  function listen(call, why) {
    if (call.listening || call.ended) return;
    call.listening = true;
    send(call, { type: 'input_audio_buffer.clear' });
    send(call, { type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: { ...TURN_DETECTION } } } } });
    say({ evt: 'webcall.listen', callId: call.callId, why });
  }

  /** The greeting's response is done: listening starts once its audio has played, or at once if it did not complete. */
  function greetingDone(call, response) {
    if (response?.status !== 'completed') { listen(call, 'greeting_not_completed'); return; }
    const ms = count(response?.usage?.output_token_details?.audio_tokens) * AUDIO_TOKEN_MS + PLAYOUT_MARGIN_MS;
    const at = (call.greetAudioAt ?? now()) + ms;
    call.timers.push(timer(() => listen(call, 'greeting_length'), Math.max(0, at - now())));
  }

  function onEvent(call, data) {
    if (call.ended) return;
    let msg;
    try { msg = JSON.parse(typeof data === 'string' ? data : String(data)); } catch { return; }
    switch (msg?.type) {
      case 'response.created':
        call.requested = false;
        call.responding = true;
        // Nothing else can start a response before listening is on: this one is the greeting.
        if (!call.listening && call.greetId === null) call.greetId = typeof msg.response?.id === 'string' ? msg.response.id : '';
        break;
      case 'response.done':
        if (!call.listening && call.greetId !== null && msg.response?.id === call.greetId) greetingDone(call, msg.response);
        responseDone(call, msg.response);
        break;
      case 'output_audio_buffer.started':
        if (msg.response_id === call.greetId) call.greetAudioAt = now();
        break;
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        if (msg.response_id === call.greetId) listen(call, 'greeting_played');
        break;
      case 'session.updated': sessionUpdated(call, msg.session); break;
      // The visitor speaking is proof of life too (Codex r1): OpenAI hears them over WebRTC, so a dropped poll path (the
      // tunnel) does not hang up a call while they talk. A closed tab sends no audio, so this never keeps one alive.
      case 'input_audio_buffer.speech_started': watchPage(call); break;
      case 'conversation.item.input_audio_transcription.completed': watchPage(call); addLine(call, 'Visitor', msg.transcript); break;
      case 'response.output_audio_transcript.done': addLine(call, 'AI', msg.transcript); break;
      case 'error':
        say({ level: 'warn', evt: 'webcall.openai_error', callId: call.callId, type: short(msg.error?.type), code: short(msg.error?.code) });
        // Most often a response.create that was refused: it will not start, so it no longer keeps the call busy.
        call.requested = false;
        // The greeting never started: nothing to wait for.
        if (call.greetId === null) listen(call, 'greeting_refused');
        flushPending(call);
        break;
      default: break;
    }
  }

  /**
   * The API sends one session.update (listen(): turn detection on after the greeting), and the page cannot send any (it
   * has no data channel). A session.updated that only echoes what the API sent (the same instructions, the same tool
   * names) is logged once and the call goes on (review r1 #3);
   * anything else is tampering: the log names the fields that differ (never their content) and the call is hung up.
   */
  function sessionUpdated(call, session) {
    const s = session && typeof session === 'object' ? session : {};
    const names = Array.isArray(s.tools) ? s.tools.map((t) => (typeof t?.name === 'string' ? t.name : '')).sort() : null;
    const fields = [];
    if (s.instructions !== call.sent.instructions) fields.push('instructions');
    if (!names || names.length !== call.sent.tools.length || names.some((n, i) => n !== call.sent.tools[i])) fields.push('tools');
    if (!fields.length) {
      if (!call.echoLogged) { call.echoLogged = true; say({ evt: 'webcall.session_echo', callId: call.callId }); }
      return;
    }
    say({ level: 'warn', evt: 'webcall.tamper', callId: call.callId, fields });
    end(call.callId, 'tamper').catch(() => {});
  }

  function sidebandDown(call) {
    if (call.ended) return;
    if (!call.opened) say({ level: 'warn', evt: 'webcall.sideband_failed', callId: call.callId });
    end(call.callId, call.opened ? 'closed' : 'sideband_failed').catch(() => {});
  }

  function openSideband(call) {
    const ws = new WebSocketImpl(SIDEBAND_URL(call.callId), { headers: { Authorization: `Bearer ${call.key}` } });
    call.ws = ws;
    call.timers.push(timer(() => { if (!call.opened) sidebandDown(call); }, SIDEBAND_OPEN_MS));
    ws.onopen = () => {
      // An upgrade that finishes after the call ended (deadline, hang-up) starts nothing (Codex 153 r2 C1).
      if (call.ended) return;
      call.opened = true;
      requestResponse(call, { instructions: GREETING[call.locale] ?? GREETING.en });
      call.timers.push(timer(() => listen(call, 'greeting_timeout'), GREETING_MAX_MS));
    };
    ws.onmessage = (ev) => onEvent(call, ev?.data);
    ws.onerror = () => sidebandDown(call);
    ws.onclose = () => sidebandDown(call);
  }

  /** Starts a call; endAll waits for a start that is still running. */
  function start(input = {}) {
    const p = startCall(input);
    inflight.add(p);
    p.then(() => inflight.delete(p), () => inflight.delete(p));
    return p;
  }

  async function startCall({ sdp, locale, page, attr } = {}) {
    const st = status();
    if (!st.available) throw codeError('NOT_AVAILABLE', `web call not available: ${st.why}`);
    if (!offerOk(sdp)) throw codeError('BAD_BODY', 'sdp must be an audio-only WebRTC offer (no video, no data channel), at most 20,000 characters');
    const lang = locale === 'ar' ? 'ar' : 'en';
    const prompt = promptFor(lang);
    if (!prompt) {
      say({ level: 'warn', evt: 'webcall.no_prompt' });
      throw codeError('NOT_AVAILABLE', 'web call not available: no prompt');
    }
    const k = keyNow();
    const hold = `pending:${++holdN}`;
    if (!k || !minutes.reserve(hold, maxS)) throw codeError('NOT_AVAILABLE', 'web call not available');
    pending += 1;
    const unhold = () => { minutes.release(hold); pending -= 1; };

    const session = callSession({ cfg, instructions: prompt, locale: lang });
    let res;
    try {
      const form = new FormData();
      form.set('sdp', sdp);
      form.set('session', JSON.stringify(session));
      res = await fetchImpl(OPENAI_CALLS_URL, {
        method: 'POST', headers: { Authorization: `Bearer ${k}` }, body: form, signal: AbortSignal.timeout(START_TIMEOUT_MS),
      });
    } catch (err) {
      unhold();
      say({ level: 'warn', evt: 'webcall.start_failed', why: err?.name === 'TimeoutError' ? 'timeout' : 'network' });
      throw codeError('AI_UNAVAILABLE', 'OpenAI did not answer');
    }
    const callId = CALL_ID_RE.exec(String(res.headers?.get?.('location') ?? ''))?.[1] ?? null;
    if ((res.status !== 200 && res.status !== 201) || !callId) {
      unhold();
      say({ level: 'warn', evt: 'webcall.start_failed', why: callId ? 'status' : 'no_call_id', status: res.status });
      throw codeError('AI_UNAVAILABLE', 'OpenAI refused the call');
    }
    let answer = '';
    try { answer = await res.text(); } catch { answer = ''; }
    if (!answer.trim()) {
      unhold();
      say({ level: 'warn', evt: 'webcall.start_failed', why: 'no_answer', callId });
      await hangUp(callId, k);
      throw codeError('AI_UNAVAILABLE', 'OpenAI sent no answer');
    }
    if (closing) {
      // The API is shutting down: this call would have no sideband and no 5:00 hang-up after the restart.
      unhold();
      say({ level: 'warn', evt: 'webcall.start_failed', why: 'closing', callId });
      await hangUp(callId, k);
      throw codeError('AI_UNAVAILABLE', 'the service is restarting');
    }
    // The pending hold becomes the call's own reservation, in one synchronous step (nothing can start in between).
    unhold();
    minutes.reserve(callId, maxS);

    const attrIds = attr && typeof attr === 'object' && !Array.isArray(attr)
      ? Object.fromEntries(ATTR_KEYS.map((x) => [x, typeof attr[x] === 'string' ? attr[x] : null])) : {};
    const call = {
      callId, locale: lang, page: typeof page === 'string' && page ? page.slice(0, 300) : null, attr: attrIds, key: k,
      startedAt: now(), timers: [], watch: null, ws: null, opened: false, ended: false,
      // What the API sent, for the tamper guard: the instructions and the sorted tool names (never logged).
      sent: { instructions: prompt, tools: session.tools.map((t) => t.name).sort() }, echoLogged: false,
      responding: false, requested: false, toolsRunning: 0, wrapPending: false, replyPending: false,
      // The greeting (listen): its response id once created, when its audio started playing, and listening on yet.
      greetId: null, greetAudioAt: null, listening: false,
      transcript: [], chars: 0, tokens: zeroTokens(),
    };
    calls.set(callId, call);
    store.createCall({ callId, locale: lang, page: call.page });
    if (maxS > WRAP_UP_BEFORE_S) {
      call.timers.push(timer(() => wrapUp(call), (maxS - WRAP_UP_BEFORE_S) * 1000));
    }
    call.timers.push(timer(() => { end(callId, 'limit').catch(() => {}); }, maxS * 1000));
    watchPage(call);
    try {
      openSideband(call);
    } catch {
      say({ level: 'warn', evt: 'webcall.sideband_failed', callId });
      await end(callId, 'sideband_failed');
      throw codeError('AI_UNAVAILABLE', 'the sideband could not open');
    }
    say({ evt: 'webcall.start', callId, locale: lang, page: call.page, visitorSession: attrIds.session_id ?? null });
    return { sdp: answer, callId, maxSeconds: maxS };
  }

  /** (Re)arm the abandoned-page timer: it ends the call unless the page asks for the call's context before it fires. */
  function watchPage(call) {
    if (call.watch) { try { clearTimer(call.watch); } catch { /* gone */ } }
    call.watch = timer(() => { call.watch = null; end(call.callId, 'abandoned').catch(() => {}); }, ABANDON_AFTER_MS);
  }

  /** The page asked for the call's context (it is still there). Unknown and ended calls are ignored. */
  function polled(callId) {
    const call = calls.get(String(callId));
    if (!call || call.ended) return false;
    watchPage(call);
    return true;
  }

  /**
   * End a call once: hang up at OpenAI (billing stops), close the sideband, mark the store's call ended, settle the
   * minutes to the real seconds, write the calls.jsonl record and log it. False for an unknown or ended call.
   */
  async function end(callId, why = 'visitor') {
    const call = calls.get(callId);
    if (!call || call.ended) return false;
    call.ended = true;
    calls.delete(callId);
    for (const h of call.timers) { try { clearTimer(h); } catch { /* gone */ } }
    if (call.watch) { try { clearTimer(call.watch); } catch { /* gone */ } call.watch = null; }
    const seconds = Math.max(0, Math.round((now() - call.startedAt) / 1000));
    try { store.endCall(callId); } catch { /* the record still goes */ }
    // In a try too (follow-up of review r1 Claude C4): a failed settle must not stop the hang-up below (billing).
    try { minutes.settle(callId, seconds); } catch (err) {
      say({ level: 'error', evt: 'webcall.settle_failed', callId, error: short(err?.code ?? err?.name) });
    }
    // Read in a try (review final C1): nothing here may stop end() before the hang-up below (billing).
    let leadCaptured = false;
    let leadId = null;
    let shown = [];
    try {
      const stored = store.getCall(callId);
      leadCaptured = stored?.leadCaptured === true;
      leadId = typeof stored?.leadId === 'string' ? stored.leadId : null;
      shown = (Array.isArray(stored?.cards) ? stored.cards : []).map((c) => String(c?.id ?? '')).filter(Boolean);
    } catch (err) {
      say({ level: 'warn', evt: 'webcall.record_state_failed', callId, error: short(err?.code ?? err?.name) });
    }
    let usd = null;
    try { usd = priceTokens(model, call.tokens); } catch { /* the record still goes, without a price */ }
    try {
      // leadId + shown (review r2, Codex C1): the Calls page's backfill reads them from here too.
      appendJsonl(dataDir, 'calls.jsonl', {
        ts: new Date(now()).toISOString(), callId, engine: 'webcall', locale: call.locale, page: call.page, seconds,
        endedBy: why, leadCaptured, leadId, shown, usd, transcript: call.transcript.join('\n').slice(0, TRANSCRIPT_MAX_CHARS),
      });
    } catch (err) {
      say({ level: 'error', evt: 'webcall.record_failed', callId, error: short(err?.code ?? err?.name) });
    }
    say({ evt: 'webcall.end', callId, seconds, endedBy: why, usd, lead: leadCaptured });
    // The hang-up at OpenAI starts first (billing, Codex r1 C10); the Calls page's row (index.mjs: lib/calls.mjs
    // addWeb, text only) is written while it is on its way, so a shutdown that stops waiting for a slow hang-up still
    // has the row before db.close() (review r2: Codex C2, Claude C1). Its failure is only a log line.
    const hung = hangUp(callId, call.key);
    try {
      onRecord?.({
        callId, startedAt: call.startedAt, seconds, locale: call.locale, page: call.page, endedBy: why,
        leadId, leadCaptured, shown, transcript: call.transcript.join('\n'),
      });
    } catch (err) {
      say({ level: 'error', evt: 'webcall.calls_row_failed', callId, error: short(err?.code ?? err?.name) });
    }
    await hung;
    try { call.ws?.close(); } catch { /* already closed */ }
    return true;
  }

  /**
   * Shutdown (review r1 #1): no new call from now on, every live call ended (hung up at OpenAI), and the starts still
   * waiting on OpenAI finished (each hangs its call up). The caller awaits this before the process exits.
   */
  async function endAll(why = 'shutdown') {
    closing = true;
    await Promise.all([
      ...[...calls.keys()].map((id) => end(id, why)),
      ...[...inflight].map((p) => p.catch(() => {})),
    ]);
  }

  return { status, start, end, endAll, live, polled };
}
