/**
 * Bona's AI assistant on the OpenAI API (brain/DESIGN-brain.md §2-§4, §10; PLAN T25, PR-BR).
 * Zero dependencies: the Responses API over `fetch` (lib/brain/openai.mjs, T25b), the tools
 * run in-process through the concierge handlers (`runTool` = tools.run), and the output is Retell-shaped, so dana-wa's
 * `answerFrom` / `handoffDetails`, actions' `extractActions` and dana-commit read it unchanged.
 *
 * INERT until PR-B3 (T12) calls `turn()`: building it reads files only (the key file, then the
 * prompt and the site facts), never the network, and starts no timer. Without
 * `~/.secrets/bona-brain.env` (one name, BONA_OPENAI_API_KEY; read here only, never through
 * env.mjs, so the key is never in `cfg.env`, which every tool handler sees) it is
 * `configured: false` and every turn is `off`. A generic OPENAI_API_KEY anywhere is ignored, and
 * the key goes to no host but a PROVIDERS one.
 *
 * `~` is the HOME of the configured environment (`cfg.env.HOME`; the bona-api unit sets it, and
 * lib/env.mjs finds ~/.secrets through the same HOME), never `os.homedir()` on its own: an app or
 * a test built with its own env (`env: {}`) reads no real key. deploy.sh runs the full suite on
 * the VPS as the key's owner before every restart, so a test must never pick the key up.
 *
 *   turn({ route:'wa'|'mail'|'web', leadId, language:'ar'|'en', autoMode, history, batchText, leadFacts,
 *          turnContext:{ firstReply, reach? }, toolNames, earlierReplies, deadlineMs = 40 000, spendShare? })
 *     → { ok:true, model, backup, rounds, ms, usd, usage:{in, cached, out, reasoning},
 *         toolCalls:[{id, name, args, result, ok}], messages:[Retell-shaped], guard:{ repaired } }
 *     | { ok:false, code }  (lib/brain/errors.mjs)
 *   history:   [{ role:'user'|'assistant'|'team', content }] (historyFromInbox builds it from the inbox)
 *   earlierReplies: the texts of this lead's earlier replies the guard passed (wa_outbox dana rows with
 *              guarded=1; T12); their amounts are allowed again. Email and web hand in none.
 *   route 'web' (T28): the website chat, from index.mjs while BONA_WEB_CHAT_BRAIN=1. leadId is the chat session id
 *              (no LEAD- id, so never journalled), toolNames the five website tools, leadFacts { page } only,
 *              deadlineMs 25 000, spendShare 0.5; its tools reach index.mjs's runTool wrapper (the session's
 *              metadata, the typed phone).
 *   deadlineMs below LIMITS.turnMs (the website's): the caller gave the turn less time than the brain's own, so a
 *              failure that time decided says nothing of the provider WhatsApp meets. A timeout, or a failure before
 *              every model was tried (the backup had no time), never counts toward the shared breaker or /health's
 *              10 minutes, and as the half-open trial it only frees the trial (T28 fix round 1, Claude B1).
 *   spendShare (0 < share < 1; the website's 0.5): before each paid request of the turn the totals (every website
 *              request already counted at its most) plus this one at its most (`mostMicro`) must stay below that
 *              share of the day and the month stop, else the turn ends `budget` (no request, no stop alert: the
 *              share is no stop). So parallel website turns can never spend WhatsApp's part (Codex 3).
 *   route 'web' money (owner, 7 Dec 2026): every website request counts the most it can cost, never less and never
 *              given back. That most is added to the day and the month counter BEFORE the request is sent, with the
 *              store's atomic add (team.addBrainSpend, `value = value + most`, so no stale read can undo it); an add
 *              that is refused or whose outcome is unknown sends nothing (`budget`; a commit stays counted). The
 *              answer, its usage, a restart or a crash change nothing: the counters only grow, and a request a process
 *              left in flight is already counted, once. Its usage is read for the brain.call journal line (and the
 *              turn's token counts) only, never for the counters; the turn's `usd` is what it counted. One request
 *              in flight at a Riyadh midnight counts in the day and month it was sent in (`countMost`).
 *
 * The loop (§3.4): rounds 1-3 `tool_choice:'auto'`, round 4 `'none'`; at most 6 tools, request_human
 * included (the rest answer `tool_limit`; in a batch request_human runs first, so the cap never
 * refuses it while a tool is left);
 * a tool not offered on the route answers `tool_not_offered` and never runs; a thrown or slow
 * tool (10 s) answers the WhatsApp `tool_failed` note; 15 s per model call, 40 s per turn. The
 * reply guard checks the final text; one repair call (the draft is dropped, the note follows the
 * last user/tool message), then `guard`. A response cut off at the token cap is `bad_response`.
 * A `rate`, `down`, `timeout` or `bad_response` restarts the whole turn on the backup model when
 * at least 12 s remain and BONA_BRAIN_BACKUP_MODE is `answer`; a refusal is never retried
 * elsewhere. The caps are per turn (§2.4): the backup restart gets only what the main model left
 * of the 4 answer calls, the 1 repair call and the 6 tools, inside the same 40 s (tools only
 * read, so running them again is safe). Every request sent uses up a call, answered or not (an
 * HTTP error, a network error, a timeout, a rate-limit retry); one never sent (a runaway stop, no
 * time left) does not. A turn with no answer call left starts no backup and makes no retry.
 *
 * State (§4.1): quota/auth → `out` for 10 min (no call; then one half-open trial, a turn or a
 * classification, while the others get the out code with no call until it answers; the free
 * GET /v1/models probe clears `auth` early), with the restart-safe `brain_out` marker and one
 * `brain_out` alert. The out gate is checked before every paid request, as the runaway stops
 * are: a turn already in flight when another caller opens the outage sends no further round,
 * backup or repair (it ends with the out code and leaves the out state as it is), and only the
 * trial's success ends an outage (an answer to a request sent before it opened proves nothing).
 * After a restart with the marker set, the next turn is the trial at once, but `health().ok`
 * stays false until a turn or a classification works: the marker is a bare instant
 * (team.mjs), so it cannot say whether the outage was `auth` (a probe would prove the fix) or
 * `quota` (a probe proves nothing), and a key swap plus restart (§2.3) stays red until a client
 * writes (T14/T18: the Kuma "Bona AI" monitor). 3 rate limits in 5 min → the main model cools
 * down for 60 s (turns start on the backup). 3 turns that fail on every model in 10 min
 * (down/timeout) → the breaker opens for 5 min, then one trial (a WhatsApp turn or, when WhatsApp
 * is quiet, a mail classification). 3 bad responses in an hour → one `brain_bug` alert.
 *
 * Money (§2.4): every response's usage × lib/brain/prices.mjs → the restart-safe markers
 * `brain_usd_day` (`YYYY-MM-DD:<micro-USD>`) and `brain_usd_month` (`YYYY-MM:<micro-USD>`),
 * Riyadh time; `brain_spend` alerts at 80% and 100% of BONA_BRAIN_MONTH_ALERT_USD
 * (`brain_month_alerted`); the runaway stops (BONA_BRAIN_DAY_STOP_USD / _MONTH_STOP_USD, or the owner's lower
 * limits from the Team page, lib/spend-limits.mjs; an owner limit of 0 is a stop always reached) → `budget`,
 * checked before every paid request (each round, the backup, the repair, a classification) and
 * after every response: the request that crosses a stop ends its turn at once with `budget` (also
 * when it carried the answer) and the stop alert goes out in that turn, once per day or month. A paid request is sent
 * only with room under both stops for its most plus the most of every request in flight (roomFor, Part D fix round 1).
 * `health().ok` is false while a stop is reached. A website request is counted at its most before it is sent
 * (above), so the stops and the month alerts read counted spend for it: they may fire early, never late.
 *
 * Alerts go to the injected `alert(code, meta)` (T14 wires it to the owner notes and web push);
 * meta holds codes and levels only. The journal has no text and no digits from a client:
 * brain.call {route, model, ms, code, inTok, cachedTok, outTok, reasoningTok} (the tokens the provider reported; on
 * route web they never reach the counters), brain.meter_failed {kind: 'read'|'write'},
 * brain.turn {leadId, model, backup, rounds, tools, ms, usd, code}, brain.guard {leadId, kind},
 * brain.bad_tool {name}, brain.probe {ok, code}. `turn()`, `classify()` and `reachNeed()` never reject.
 */
import path from 'node:path';
import { loadEnvFile } from './env.mjs';
import { BRAIN_DEFAULTS } from './config.mjs';
import { effectiveStops } from './spend-limits.mjs';
import { WORKTREE_LISTINGS } from './inventory.mjs';
import { createSiteFacts } from './site-facts.mjs';
import { checkReply, REPAIR_NOTE } from './reply-guard.mjs';
import { identity as personaIdentity } from './persona.mjs';
import { DEFAULT_BASE_URL, providerFor } from './brain/providers.mjs';
import { codeFromHttp, codeFromThrown, neverSent, BACKUP_CODES, OUT_CODES, CODES } from './brain/errors.mjs';
import { requestBody, parseCompletion, assistantMessage, safetyIdentifier, cacheKey, retryAfterMs, usageOf, RESPONSES_PATH, MODELS_PATH, MAX_OUTPUT_TOKENS } from './brain/openai.mjs';
import { toolsFor, routeToolNames, schemaArgNames } from './brain/tool-schemas.mjs';
import { loadPrompts, systemPrompt, contextNote, clientTurn, PROMPT_DIR, CHANNEL_SECTIONS } from './brain/prompt.mjs';
import { minimise as defaultMinimise, minimiseParts } from './brain/minimise.mjs';
import { costMicroUsd as defaultCost, isPriced } from './brain/prices.mjs';

export const KEY_NAME = 'BONA_OPENAI_API_KEY';
export const KEY_FILE_NAME = 'bona-brain.env';

export const LIMITS = Object.freeze({
  callMs: 15_000, toolMs: 10_000, turnMs: 40_000, backupMinMs: 12_000, answerCalls: 4, repairCalls: 1, tools: 6, toolResultChars: 4_000,
  historyChars: 3_000, batchChars: 4_000, outMs: 10 * 60_000, rateCooldownMs: 60_000, rateWindowMs: 5 * 60_000, rateCount: 3, rateRetryMaxMs: 3_000,
  breakerCount: 3, breakerWindowMs: 10 * 60_000, breakerOpenMs: 5 * 60_000, bugCount: 3, bugWindowMs: 60 * 60_000, failedWindowMs: 10 * 60_000,
});

/** Tokens a request may bill beyond the UTF-8 bytes of its body (role and tool framing): part of a website request's most (T28). */
const FRAMING_TOKENS = 2_000;
/**
 * What one request can bill (T28): at most every UTF-8 byte of its body as an input token (a token is at least one
 * byte) plus FRAMING_TOKENS for the role and tool framing, and the output cap it was sent with (`max_output_tokens`).
 */
function boundsOf(payload, body) {
  const out = Number.isSafeInteger(body?.max_output_tokens) && body.max_output_tokens > 0 ? body.max_output_tokens : MAX_OUTPUT_TOKENS;
  return { in: Buffer.byteLength(payload, 'utf8') + FRAMING_TOKENS, out };
}

/** What a tool call answers when it is refused or fails (never dropped: every tool_call gets an answer). */
const TOOL_FAILED = JSON.stringify({ error: 'tool_failed', note: 'say you cannot check that right now; a person can help' });
const TOOL_NOT_OFFERED = JSON.stringify({ error: 'tool_not_offered' });
const TOOL_LIMIT = JSON.stringify({ error: 'tool_limit', note: 'answer with what you already have' });
/** The hand-over tool (it only notes the hand-over, tools.mjs): it runs first in a batch, so the 6-tool cap never refuses it while a tool is left. */
const HANDOVER_TOOL = 'request_human';
/**
 * The hand-over kinds after which a chat Bona Reach opened may end the turn with no words: the client's stop (an opt-out),
 * data, or polite no (`declined`). Any call of the turn counts, as lib/dana-wa.mjs `requestKind` reads it (PR 134 r2).
 */
const SILENT_STOP_KINDS = new Set(['stop', 'privacy', 'deletion', 'declined']);
const SOURCES = Object.freeze({ wa: 'bona-whatsapp', mail: 'bona-email', web: 'bona-web' });
const TEAM_PREFIX = '[Bona team member] ';
const CONTEXT_ROWS = 10;
const ROW_CHARS = 300;
const DAY_MS = 86_400_000;
const LEAD_ID_RE = /^LEAD-[A-Za-z0-9-]{1,60}$/;
/** A tool name the journal may carry (`brain.bad_tool`): no digits, so a made-up name never logs a number. */
const TOOL_NAME_RE = /^[a-z][a-z_]{0,39}$/;
const OFF = Object.freeze({ ok: false, code: 'off' });
const fail = (code) => ({ ok: false, code });

const CLASSIFY_FORMAT = Object.freeze({
  type: 'json_schema',
  json_schema: {
    name: 'mail_class',
    strict: true,
    schema: {
      type: 'object', additionalProperties: false, required: ['class', 'wants'],
      properties: { class: { type: 'string', enum: ['client', 'not_client', 'unsure'] }, wants: { type: 'string' } },
    },
  },
});
const CLASSES = new Set(['client', 'not_client', 'unsure']);

/**
 * Bona Reach (lib/reach/need.mjs): what an old TK enquiry asks for, as fixed fields the matcher can compare. Strict:
 * every field is required, the intent and the kinds are enums, a value the enquiry does not give is null (or []).
 */
const REACH_INTENTS = Object.freeze(['buy', 'invest', 'rent', 'sell', 'unknown']);
const REACH_KINDS = Object.freeze(['house', 'apartment', 'land', 'building']);
const REACH_NEED_FORMAT = Object.freeze({
  type: 'json_schema',
  json_schema: {
    name: 'reach_need',
    strict: true,
    schema: {
      type: 'object', additionalProperties: false,
      required: ['intent', 'kinds', 'districts', 'city', 'budgetMin', 'budgetMax', 'bedsMin', 'summary_en', 'summary_ar'],
      properties: {
        intent: { type: 'string', enum: [...REACH_INTENTS] },
        kinds: { type: 'array', items: { type: 'string', enum: [...REACH_KINDS] } },
        districts: { type: 'array', items: { type: 'string' } },
        city: { type: ['string', 'null'] },
        budgetMin: { type: ['number', 'null'] },
        budgetMax: { type: ['number', 'null'] },
        bedsMin: { type: ['integer', 'null'] },
        summary_en: { type: 'string' },
        summary_ar: { type: 'string' },
      },
    },
  },
});
/** The most of an enquiry the need reader sends: TK's view already cuts each field short; this bounds the whole. */
const REACH_INPUT_CHARS = 3000;
/** An amount in SAR the matcher may compare: above 0, at most 10 billion (anything more is a misread). */
const sar = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1e10 ? Math.round(v) : null);

/**
 * The key file createBrain reads when it is handed none: `<cfg.env.HOME>/.secrets/bona-brain.env` (never os.homedir():
 * no HOME in the configured env, no key). The website voice call (lib/webcall.mjs) reads the same file through it.
 */
export function defaultKeyFile(cfg = {}) {
  const home = typeof cfg?.env?.HOME === 'string' && path.isAbsolute(cfg.env.HOME) ? cfg.env.HOME : null;
  return home ? path.join(home, '.secrets', KEY_FILE_NAME) : null;
}

/** The key from bona-brain.env, or null: one printable token, nothing else read from the file. */
export function readKey(file) {
  const v = loadEnvFile(file)[KEY_NAME];
  return typeof v === 'string' && /^[\x21-\x7e]{8,512}$/.test(v) ? v : null;
}

const clipChars = (s, max) => Array.from(String(s ?? '')).slice(0, max).join('');
const oneLine = (v, max) => clipChars(String(v ?? '').replace(/\s+/g, ' ').trim(), max);
const textOrMedia = (m) => (typeof m?.text === 'string' && m.text.trim() ? m.text.trim() : (m?.media_type ?? '[message]'));

/**
 * The conversation so far as role turns, from the inbox rows (dana-wa's recentContext rule: the
 * last 10 rows, each at most 300 characters, together at most 3,000, the newest kept). Client
 * rows are `user`, Dana's `assistant`, every other outbound row (staff, the owner's number) `team`.
 * Each row is masked before it is clipped, so a phone across the cut never leaves part of it.
 */
export function historyFromInbox(rows, { exclude = new Set() } = {}) {
  return inboxTurn(rows, { exclude }).history;
}

/**
 * What a turn gets from the inbox rows, as dana-wa hands them to turn() (PLAN T12): `history` (historyFromInbox's
 * turns: the rows not in `exclude`), `batchText` (the client's rows in `exclude`, this batch, one per line) and
 * `batchParts` (those rows, one each: hand them to turn() so their boundaries hold through its masking). The
 * client's rows, the batch's included, are masked as ONE series (minimiseParts) before any is clipped, so a number
 * split across two of them, or cut by the 300-character clip, never leaves a piece in clear (Codex r10, r11); ours
 * are masked on their own.
 */
export function inboxTurn(rows, { exclude = new Set() } = {}) {
  const all = (Array.isArray(rows) ? rows : []).filter(Boolean);
  const texts = all.map((m) => String(textOrMedia(m)));
  const ins = all.flatMap((m, i) => (m.direction === 'in' ? [i] : []));
  const masked = texts.map((t) => defaultMinimise(t));
  minimiseParts(ins.map((i) => texts[i])).forEach((t, k) => { masked[ins[k]] = t; });
  const batchParts = all.flatMap((m, i) => (exclude.has(m.key_id) && m.direction === 'in' ? [masked[i]] : []));
  const batchText = batchParts.join('\n');
  const list = all.map((m, i) => ({ m, text: masked[i] })).filter(({ m }) => !exclude.has(m.key_id)).slice(-CONTEXT_ROWS);
  const turns = list.map(({ m, text }) => ({ role: m.direction === 'in' ? 'user' : m.sender_kind === 'dana' ? 'assistant' : 'team', content: oneLine(text, ROW_CHARS) }));
  const size = () => turns.reduce((n, t) => n + t.content.length, 0);
  while (turns.length > 1 && size() > LIMITS.historyChars) turns.shift();
  return { history: turns, batchText, batchParts };
}

/** Retell-shaped messages: each tool call's invocation and result, then the answer. */
export function retellMessages(toolCalls, text) {
  const out = [];
  for (const c of Array.isArray(toolCalls) ? toolCalls : []) {
    out.push({ role: 'tool_call_invocation', tool_call_id: c.id, name: c.name, arguments: JSON.stringify(c.args ?? {}) });
    out.push({ role: 'tool_call_result', tool_call_id: c.id, content: typeof c.result === 'string' ? c.result : JSON.stringify(c.result ?? null) });
  }
  if (typeof text === 'string' && text) out.push({ role: 'agent', content: text });
  return out;
}

const riyadhDay = (ms) => new Date(Number(ms) + 3 * 3_600_000).toISOString().slice(0, 10);
const percentile = (values, p) => {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

/**
 * @param {object} deps
 * @param {object} [deps.cfg]  loadConfig(): the models, the backup mode and the $ knobs (never the key)
 * @param {(name: string, envelope: object) => Promise<string>} [deps.runTool]  tools.run
 * @param {object} [deps.team]  createTeam(): the brain_* markers
 * @param {Function} [deps.fetchImpl]
 * @param {() => number} [deps.now]
 * @param {(e: object) => void} [deps.log]
 * @param {(code: string, meta: object) => void} [deps.alert]  brain_out / brain_spend / brain_bug (T14 wires it)
 * @param {string} [deps.keyFile]  default <HOME>/.secrets/bona-brain.env, HOME = deps.home, else cfg.env.HOME
 *   (never os.homedir(): no HOME in the configured env, no key)
 * @param {string} [deps.home]
 * @param {string} [deps.baseUrl]  default https://api.openai.com/v1; refused unless a PROVIDERS host
 * @param {object} [deps.siteFacts]  default createSiteFacts over the folder of cfg.inventoryFile
 * @param {string} [deps.promptDir]  default services/api/prompts
 * @param {object} [deps.limits]  test-only overrides of LIMITS
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 */
export function createBrain(deps = {}) {
  const {
    cfg = {}, runTool = null, team = null, fetchImpl = globalThis.fetch, now = () => Date.now(), log = () => {}, alert = () => {},
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), minimise = defaultMinimise, guard = { checkReply }, prices = { costMicroUsd: defaultCost },
  } = deps;
  const limits = { ...LIMITS, ...(deps.limits ?? {}) };
  const envHome = typeof cfg.env?.HOME === 'string' && path.isAbsolute(cfg.env.HOME) ? cfg.env.HOME : null;
  const home = deps.home ?? envHome;
  const keyFile = deps.keyFile ?? (home ? path.join(home, '.secrets', KEY_FILE_NAME) : null);
  const baseUrl = String(deps.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const models = {
    main: cfg.brainModel ?? BRAIN_DEFAULTS.model,
    backup: cfg.brainBackupModel ?? BRAIN_DEFAULTS.backupModel,
    classify: cfg.brainClassifyModel ?? BRAIN_DEFAULTS.classifyModel,
  };
  const backupMode = cfg.brainBackupMode ?? BRAIN_DEFAULTS.backupMode;
  const usd = {
    alert: cfg.brainMonthAlertUsd ?? BRAIN_DEFAULTS.monthAlertUsd,
    // The env stops are the ceiling; the owner may lower them on the Team page (lib/spend-limits.mjs: never above the
    // ceiling, an empty or unreadable limit is the ceiling). Read at every check, so a saved limit applies at once.
    get dayStop() { return effectiveStops({ cfg, team }).dayStop; },
    get monthStop() { return effectiveStops({ cfg, team }).monthStop; },
  };
  const say = (e) => { try { log(e); } catch { /* a journal failure never breaks a turn */ } };
  const tell = (code, meta) => { try { alert(code, meta); } catch { /* the alert sink is best effort */ } };

  /* ---------------- configuration: files only, never the network ---------------- */
  let key = null;
  let prompts = { assistant: null, classify: null };
  let siteFacts = null;
  const setupFailure = (() => {
    if (!providerFor(`${baseUrl}/`)) return 'host';
    if (typeof fetchImpl !== 'function' || typeof runTool !== 'function') return 'deps';
    key = keyFile ? readKey(keyFile) : null;
    if (!key) return 'key';
    prompts = loadPrompts({ dir: deps.promptDir ?? PROMPT_DIR });
    if (typeof prompts.assistant !== 'string') return 'prompt';
    siteFacts = deps.siteFacts ?? createSiteFacts({ dir: path.dirname(cfg.inventoryFile ?? WORKTREE_LISTINGS), now });
    if (!siteFacts.ok()) return 'facts';
    try {
      for (const route of Object.keys(CHANNEL_SECTIONS)) {
        for (const l of ['en', 'ar']) systemPrompt({ template: prompts.assistant, route, siteFacts: siteFacts.block(l), identity: personaIdentity() });
      }
    } catch {
      return 'prompt';
    }
    if (!systemPrompt({ template: prompts.assistant, route: 'wa', siteFacts: siteFacts.block('en'), identity: personaIdentity() })) return 'prompt';
    return null;
  })();
  const configured = setupFailure === null;
  if (!configured) key = null;

  const promptCache = new Map();
  function promptFor(route, language) {
    const facts = siteFacts.block(language);
    const k = `${route}|${language}`;
    const hit = promptCache.get(k);
    if (hit && hit.facts === facts) return hit.text;
    let text = null;
    try { text = systemPrompt({ template: prompts.assistant, route, siteFacts: facts, identity: personaIdentity() }); } catch { text = null; }
    promptCache.set(k, { facts, text });
    return text;
  }

  /* ---------------- state ---------------- */
  const setting = (k) => { try { return team?.getSetting?.(k) ?? ''; } catch { return ''; } };
  /** A spend marker as stored: '' when there is none, null when the read threw (never read as zero). */
  const readMarker = (k) => { try { return String(team?.getSetting?.(k) ?? ''); } catch { return null; } };
  /** A marker write; never breaks a turn. True when it was saved (or there is no store). */
  const store = (k, v) => { try { team?.setSetting?.(k, v, { by: 'system' }); return true; } catch { return false; } };
  const state = {
    // A marker from before a restart: not ok until a call works, but the next turn tries at once.
    outCode: configured && /^\d+$/.test(setting('brain_out')) ? 'restored' : null,
    outUntil: 0,
    /** The one request after the out window (or after a restart with the marker): the half-open trial, else null. */
    outTrial: null,
    breaker: { fails: [], open: false, openUntil: 0, trial: false },
    rate: { events: [], cooldownUntil: 0 },
    bugs: [],
    bugAlertedAt: -Infinity,
    lastFailedAllAt: -Infinity,
    lastProbeOk: null,
    lastTurnBackup: false,
    stopAlerted: { day: null, month: null },
    /** The most the paid requests sent and not counted yet can cost (roomFor; the website's are counted before they go). */
    inFlightMicro: 0,
    /** The stop that last refused a request: { which, period, own, usd } (spendStop(), the owner notes' words). */
    lastStop: null,
    spend: { day: '', dayMicro: 0, month: '', monthMicro: 0, alerted: '' },
    /** Spent by this process and not saved yet (the meter, flushSpend()). */
    unsaved: { day: '', dayMicro: 0, month: '', monthMicro: 0 },
    /** Marker writes whose commit is unknown (refused, and the read-back failed): settled by the next read. */
    attempts: {},
    turns: [],
  };
  /** The website's own (T28 fix round 3): a spend counter it cannot read (webMeterBad). */
  const webMeter = { bad: false };

  function enterOut(code) {
    const t = now();
    if (state.outCode === null) {
      tell('brain_out', { code });
      if (!/^\d+$/.test(setting('brain_out'))) store('brain_out', String(t));
    }
    state.outCode = code;
    state.outUntil = t + limits.outMs;
    state.outTrial = null;
  }
  function clearOut() {
    if (state.outCode !== null || setting('brain_out') !== '') store('brain_out', '');
    state.outCode = null;
    state.outUntil = 0;
    state.outTrial = null;
  }
  /**
   * The out gate (§4.1), for a turn and a classification alike: the code to fail with and make no call, or null.
   * Inside the 10 minutes nobody calls; after them (or after a restart with the marker) exactly one caller is the
   * half-open trial (`takeOutTrial`) and the others fail until it answers: an answer clears `out`, a quota or auth
   * answer starts another 10 minutes, anything else (no answer, a throw of ours) frees it for the next caller.
   * A restored marker does not say quota or auth, so the others get `down`, as the open breaker's do.
   */
  function outBlocked(t) {
    if (state.outCode === null || (t >= state.outUntil && !state.outTrial)) return null;
    return state.outCode === 'restored' ? 'down' : state.outCode;
  }
  /**
   * The out gate before one paid request (`call`): null when there is no outage or this caller holds the trial
   * (`ctx.outTrial`), else the code to stop with. A caller that passed runTurn's or classify's gate before the
   * outage opened holds no trial, so its next request is never sent.
   */
  function outGate(ctx) {
    if (state.outCode === null || ownsOutTrial(ctx.outTrial)) return null;
    return state.outCode === 'restored' ? 'down' : state.outCode;
  }
  function ownsOutTrial(token) {
    return Boolean(token) && state.outTrial === token;
  }
  /** A success ends the outage only from the trial; with no outage it clears a stray marker, as before. */
  function clearOutAfter(token) {
    if (state.outCode === null || ownsOutTrial(token)) clearOut();
  }
  /** Past the gate while `out`: this caller is the trial. Its token, freed with `freeOutTrial` when the caller ends. */
  function takeOutTrial() {
    if (state.outCode === null) return null;
    state.outTrial = {};
    return state.outTrial;
  }
  function freeOutTrial(token) {
    if (token && state.outTrial === token) state.outTrial = null;
  }
  const inCooldown = (t) => t < state.rate.cooldownUntil;
  function noteRate(model) {
    if (model !== models.main) return;
    const t = now();
    state.rate.events = [...state.rate.events.filter((x) => t - x < limits.rateWindowMs), t];
    if (state.rate.events.length >= limits.rateCount) {
      state.rate.cooldownUntil = t + limits.rateCooldownMs;
      state.rate.events = [];
    }
  }
  function noteBug() {
    const t = now();
    state.bugs = [...state.bugs.filter((x) => t - x < limits.bugWindowMs), t];
    if (state.bugs.length >= limits.bugCount && t - state.bugAlertedAt >= limits.bugWindowMs) {
      state.bugAlertedAt = t;
      tell('brain_bug', {});
    }
  }

  /* ---------------- money ---------------- */
  /*
   * The spend meter (Codex r14-r16): the saved totals (brain_usd_day / brain_usd_month) plus what this process spent
   * and has not saved yet (`state.unsaved`), added to a saved total exactly once, when a save on top of a total just
   * read works. A marker read that throws is never zero and a refused save is never lost: while either holds, no
   * paid request is SENT (spendGate()), and one read decides both that and the stops. A response already paid for is
   * still counted and delivered. Without a store (a teamless brain) the totals live in memory (`state.spend`).
   */
  const CAP_MICRO = 999_999_999_999_999;
  const periodsOf = (t) => { const day = riyadhDay(t); return { day, month: day.slice(0, 7) }; };
  const unsavedFor = ({ day, month }) => ({
    day: state.unsaved.day === day ? state.unsaved.dayMicro : 0,
    month: state.unsaved.month === month ? state.unsaved.monthMicro : 0,
  });
  /** The totals now, from ONE read of the markers: { day, month, dayMicro, monthMicro, readable }. */
  function readSpend(t) {
    const p = periodsOf(t);
    if (!team) {
      return { ...p, dayMicro: state.spend.day === p.day ? state.spend.dayMicro : 0, monthMicro: state.spend.month === p.month ? state.spend.monthMicro : 0, readable: true };
    }
    // Every read settles a write of unknown outcome first, so a charge its marker already holds is never added again
    // (the post-response stop check included, Codex r19).
    if (Object.keys(state.attempts).length && !settleAttempts()) {
      if (!state.meterUnreadable) say({ level: 'error', evt: 'brain.meter_failed', kind: 'read' });
      state.meterUnreadable = true;
      const u0 = unsavedFor(p);
      return { ...p, dayMicro: u0.day, monthMicro: u0.month, readable: false };
    }
    const u = unsavedFor(p);
    const rd = readMarker('brain_usd_day');
    const rm = readMarker('brain_usd_month');
    if (rd === null || rm === null) {
      if (!state.meterUnreadable) say({ level: 'error', evt: 'brain.meter_failed', kind: 'read' });
      state.meterUnreadable = true;
      return { ...p, dayMicro: u.day, monthMicro: u.month, readable: false };
    }
    state.meterUnreadable = false;
    const d = /^(\d{4}-\d{2}-\d{2}):(\d{1,15})$/.exec(rd);
    const m = /^(\d{4}-\d{2}):(\d{1,15})$/.exec(rm);
    return {
      ...p,
      dayMicro: Math.min((d && d[1] === p.day ? Number(d[2]) : 0) + u.day, CAP_MICRO),
      monthMicro: Math.min((m && m[1] === p.month ? Number(m[2]) : 0) + u.month, CAP_MICRO),
      readable: true,
    };
  }
  /**
   * Save the unsaved spend on top of the totals just read (each marker on its own: a part saved is never added
   * twice). The totals (readSpend's shape) and `saved`: nothing is left unsaved.
   */
  function flushSpend(t = now()) {
    const cur = readSpend(t); // settles any write of unknown outcome first
    if (!team) return { ...cur, saved: true };
    const u = unsavedFor(cur);
    if (!cur.readable) return { ...cur, saved: false };
    // A write the store refused may still have committed (its read-back threw): the marker read back decides, so a
    // committed charge is never left unsaved and counted twice (Codex r17). When that read throws too, the value
    // tried is kept (state.attempts) and the next read settles it before anything is added (Codex r18).
    // Only the part of the unsaved spend a write carried is taken off when it is saved: a charge added since stays.
    const save = (k, v, part) => {
      if (store(k, v)) return true;
      const back = readMarker(k);
      if (back === v) return true;
      if (back === null) state.attempts[k] = { value: v, part };
      return false;
    };
    let ok = true;
    if (u.day) { if (save('brain_usd_day', `${cur.day}:${cur.dayMicro}`, u.day)) state.unsaved.dayMicro -= u.day; else ok = false; }
    if (u.month) {
      // The month alert is checked as the charge is saved, also when it was metered while the total could not be read (Codex r17).
      if (save('brain_usd_month', `${cur.month}:${cur.monthMicro}`, u.month)) { state.unsaved.monthMicro -= u.month; monthAlert(cur); } else ok = false;
    }
    if (!ok && !state.meterBroken) say({ level: 'error', evt: 'brain.meter_failed', kind: 'write' });
    state.meterBroken = !ok;
    return { ...cur, saved: ok };
  }
  function spend(micro) {
    if (!(micro > 0)) return;
    const t = now();
    const p = periodsOf(t);
    let cur;
    if (!team) {
      const before = readSpend(t);
      state.spend = { ...state.spend, day: p.day, dayMicro: Math.min(before.dayMicro + micro, CAP_MICRO), month: p.month, monthMicro: Math.min(before.monthMicro + micro, CAP_MICRO) };
      cur = readSpend(t);
    } else {
      if (state.unsaved.day !== p.day) state.unsaved = { ...state.unsaved, day: p.day, dayMicro: 0 };
      if (state.unsaved.month !== p.month) state.unsaved = { ...state.unsaved, month: p.month, monthMicro: 0 };
      state.unsaved.dayMicro += micro;
      state.unsaved.monthMicro += micro;
      flushSpend(t); // checks the month alert as it saves the charge
      return;
    }
    monthAlert(cur);
  }
  /**
   * A write whose commit is unknown (state.attempts): a marker that holds the value tried committed it, and its part
   * of the unsaved spend is saved; any other value did not. False while a marker still cannot be read.
   */
  function settleAttempts() {
    for (const [k, a] of Object.entries(state.attempts)) {
      const back = readMarker(k);
      if (back === null) return false;
      if (back === a.value) {
        // Its part is saved; a charge added after the attempt stays unsaved (never 'all of it', Codex r19), and only
        // while the unsaved amount is still for the attempt's own day or month (an attempt from 23:59, Claude r21).
        const period = a.value.split(':')[0];
        if (k === 'brain_usd_day') { if (state.unsaved.day === period) state.unsaved.dayMicro = Math.max(0, state.unsaved.dayMicro - a.part); }
        else if (state.unsaved.month === period) state.unsaved.monthMicro = Math.max(0, state.unsaved.monthMicro - a.part);
      }
      delete state.attempts[k];
      // A month charge confirmed here is checked against the alert as a save would be (Codex r19); only for the
      // current month, so a November write settled on 1 December alerts nothing (Claude r22).
      if (back === a.value && k === 'brain_usd_month') {
        const [month, micro] = a.value.split(':');
        if (month === periodsOf(now()).month) monthAlert({ month, monthMicro: Number(micro) });
      }
    }
    return true;
  }
  /** The 80% and 100% month alerts (BONA_BRAIN_MONTH_ALERT_USD), once each a month, from the totals `cur`. */
  function monthAlert(cur) {
    const level = cur.monthMicro >= usd.alert * 1e6 ? 100 : cur.monthMicro >= usd.alert * 0.8 * 1e6 ? 80 : 0;
    if (!level) return;
    // The level already sent: the marker's, or this process's own when that marker cannot be read (never sent twice, Claude r20).
    const levelOf = (v) => { const m = /^(\d{4}-\d{2}):(80|100)$/.exec(String(v ?? '')); return m && m[1] === cur.month ? Number(m[2]) : 0; };
    const done = Math.max(team ? levelOf(setting('brain_month_alerted')) : 0, levelOf(state.spend.alerted));
    if (level > done) {
      // Recorded before it is sent, so an alert sink that reads the brain back never sends it twice (Claude r22).
      state.spend.alerted = `${cur.month}:${level}`;
      store('brain_month_alerted', `${cur.month}:${level}`);
      tell('brain_spend', { level });
    }
  }
  /** 'day' | 'month' when a runaway stop is reached by the totals `cur` (one read), else null. No alert (health() reads it too). */
  function stopReached(cur = readSpend(now())) {
    const which = cur.dayMicro >= usd.dayStop * 1e6 ? 'day' : cur.monthMicro >= usd.monthStop * 1e6 ? 'month' : null;
    return which ? { which, period: which === 'day' ? cur.day : cur.month } : null;
  }
  /** 'day' | 'month' when a runaway stop is reached (one alert per day or month), else null. */
  function overBudget(cur = readSpend(now())) {
    const stop = stopReached(cur);
    if (!stop) return null;
    stopped(stop);
    return stop.which;
  }
  /**
   * A stop refused a request: kept for spendStop(), and told (`alertNow`) once per day or month. `own`: the stop in force
   * is the owner's Team-page limit, below the env ceiling (lib/spend-limits.mjs), so the owner note says so (Part D fix round 1).
   */
  function stopped(stop, alertNow = true) {
    const s = effectiveStops({ cfg, team });
    const set = stop.which === 'day' ? s.daySet : s.monthSet;
    const own = set !== null && set < (stop.which === 'day' ? s.dayCeiling : s.monthCeiling);
    state.lastStop = { ...stop, own, usd: own ? set : null };
    if (!alertNow || state.stopAlerted[stop.which] === stop.period) return;
    state.stopAlerted[stop.which] = stop.period;
    // `level: 'stop'` is what owner notes read for the stop text (T11, owner-notes.mjs alert); `stop` says which (Codex r36).
    // `period`: the Riyadh day or month this stop was checked for, the ledger's key (fix round 4: never its own clock).
    tell('brain_spend', { level: 'stop', stop: stop.which, period: stop.period, ...(own ? { own: true, usd: set } : {}) });
  }
  /** The stop that last refused a request, while its day or month lasts: { which, own, usd }, else null. */
  function spendStop() {
    const l = state.lastStop;
    const p = periodsOf(now());
    return l && l.period === (l.which === 'day' ? p.day : p.month) ? { which: l.which, own: l.own, usd: l.usd } : null;
  }
  /**
   * Part D fix round 1 (Codex HIGH): a WhatsApp, email or Reach request is counted only once its usage comes back, so
   * requests sent together at the edge of a stop could all pass it. Now a paid request is sent only when the totals, plus
   * the most every request in flight can still cost (`state.inFlightMicro`), plus its own most (mostMicro: an upper
   * bound), stay within the day and the month stop. True when it fits. A refusal with nothing in flight means no request
   * this size fits before the day or month turns or the stop is raised: it is told like a stop reached.
   */
  function roomFor(micro) {
    const cur = readSpend(now());
    if (!cur.readable) return false;
    const s = effectiveStops({ cfg, team });
    const over = (spent, stop) => spent + state.inFlightMicro + micro > stop * 1e6;
    const which = over(cur.dayMicro, s.dayStop) ? 'day' : over(cur.monthMicro, s.monthStop) ? 'month' : null;
    if (!which) return true;
    stopped({ which, period: which === 'day' ? cur.day : cur.month }, state.inFlightMicro === 0);
    return false;
  }
  /**
   * Before a paid request is SENT: 'budget' when a stop is reached, or the meter cannot be read or its unsaved spend
   * cannot be saved (fail closed), else null. The unsaved spend is saved first, and the same read decides it all.
   */
  function spendGate() {
    const cur = flushSpend();
    if (!cur.readable || !cur.saved) return 'budget';
    return overBudget(cur) ? 'budget' : null;
  }

  /*
   * The website (route web, T28): each request counts the most it can cost (`mostMicro`) in the day and the month
   * counter BEFORE it is sent, through the store's atomic add (team.addBrainSpend: `value = value + most` in one
   * transaction, so no stale read can undo it), and that count is final: it is never given back, settled or restored,
   * whatever the answer (owner, 7 Dec). Its usage is read for the journal only. So the counters only grow, a restart
   * finds a request it left in flight already counted, once, and the stops and the month alert read counted spend (they
   * may fire early, never late). One request in flight at a Riyadh midnight counts in the day and month it was sent in.
   */
  /**
   * The most one request can cost: its bounds (`boundsOf`: every UTF-8 byte of its body as an uncached input token,
   * plus FRAMING_TOKENS for the message framing, and its whole output cap). It leans high, as prices.mjs does.
   */
  function mostMicro(model, bounds) {
    return Math.min(Math.ceil(prices.costMicroUsd(model, { in: bounds.in, cached: 0, out: bounds.out })), CAP_MICRO);
  }
  /** True when the totals `cur` plus `micro` reach `share` of the day or the month stop. */
  function reachesShare(cur, share, micro) {
    const reaches = (spent, stop) => spent + micro >= stop * 1e6 * share;
    return reaches(cur.dayMicro, usd.dayStop) || reaches(cur.monthMicro, usd.monthStop);
  }
  /**
   * A turn capped at a share of the runaway stops (`spendShare`; the website's half): 'budget' when the totals (every
   * website request already counted at its most) plus this one at its most (`micro`) reach that share of the day or the
   * month stop, else null. No alert: the share is no stop (index.mjs journals it once a day). `once`: webMonthAlert's.
   */
  function shareGate(share, micro, once = null) {
    const cur = readSpend(now());
    if (!cur.readable) return 'budget';
    // A month alert already due (a crash or a refused save between a count and its alert) goes out on the next website turn.
    webMonthAlert(cur, once);
    return reachesShare(cur, share, micro) ? 'budget' : null;
  }
  /**
   * The month alert as the website path sends it (monthAlert is WhatsApp's and stays main's): the same levels and the same
   * marker, but the marker and the owner note are ONE step (fix round 3, Codex 1): the store's setSettingWith writes the
   * marker and queues the note in one SQLite transaction, kept only when the marker reads back as written and the sink
   * queued the note (it answers anything but false and does not throw; index.mjs answers false when the ledger did not
   * queue it, fix round 4, Codex 1). A note the sink did not queue, a marker write the store refused or ignored, or a
   * crash between the two leaves neither, so the alert stays due and the next website turn sends it. A store without that
   * step queues the note first and saves the marker only after it (a marker save that fails sends it again after a
   * restart, never loses it). This process's own marker (state.spend.alerted) keeps it from going twice meanwhile.
   * `once`: the levels whose unsent line this message already logged (a Set; fix round 5, Claude r4 Low): a turn checks
   * the alert before and after each count, so while owner notes are off it would log brain.alert_unsent twice a request.
   */
  function webMonthAlert(cur, once = null) {
    const level = cur.monthMicro >= usd.alert * 1e6 ? 100 : cur.monthMicro >= usd.alert * 0.8 * 1e6 ? 80 : 0;
    if (!level) return;
    const levelOf = (v) => { const m = /^(\d{4}-\d{2}):(80|100)$/.exec(String(v ?? '')); return m && m[1] === cur.month ? Number(m[2]) : 0; };
    const was = state.spend.alerted;
    if (level <= Math.max(team ? levelOf(setting('brain_month_alerted')) : 0, levelOf(was))) return;
    const mark = `${cur.month}:${level}`;
    state.spend.alerted = mark; // recorded before it is sent, as monthAlert does (never sent twice)
    const send = () => { try { return alert('brain_spend', { level }) !== false; } catch { return false; } };
    let sent = false;
    if (!team) sent = send();
    else if (typeof team.setSettingWith === 'function') {
      try { sent = team.setSettingWith('brain_month_alerted', mark, send, { by: 'system' }) === true; } catch { sent = false; }
    } else {
      sent = send();
      if (sent) store('brain_month_alerted', mark);
    }
    if (sent) return;
    state.spend.alerted = was;
    if (once?.has(mark)) return;
    once?.add(mark);
    say({ level: 'error', evt: 'brain.alert_unsent', code: 'brain_spend', alertLevel: level });
  }
  /** A spend counter as the store writes it (readSpend's shapes), or '' (none yet). */
  const COUNTER_SHAPE = { brain_usd_day: /^\d{4}-\d{2}-\d{2}:\d{1,15}$/, brain_usd_month: /^\d{4}-\d{2}:\d{1,15}$/ };
  /**
   * True when a spend counter holds a value that is neither '' nor a counter (fix round 3, Codex 2: set by hand, or
   * damaged). readSpend (main's) reads such a value as 0, and an add would write over it, so the website never reads or
   * adds to it: its turn is refused (fail closed), the stored value stays as it is, and the owner is told once a Riyadh
   * day (brain_meter; again the next day while it stays). Every refused turn asks the ledger, and the ledger alone keeps
   * it to one note a day (owner-notes.mjs `al:brain_meter:<day>`, fix round 4, Codex 4): no mark in this process, so a
   * note the ledger did not queue, or dropped while owner notes were paused, is queued again on the next refused turn
   * once it can be (fix round 5, Codex r4 Medium). A counter that cannot be read at all is readSpend's (unreadable).
   */
  function webMeterBad() {
    if (!team) return false;
    const bad = Object.entries(COUNTER_SHAPE).some(([k, shape]) => {
      const v = readMarker(k);
      return v !== null && v !== '' && !shape.test(v);
    });
    if (!bad) { webMeter.bad = false; return false; }
    if (!webMeter.bad) say({ level: 'error', evt: 'brain.meter_failed', kind: 'value' });
    webMeter.bad = true;
    try { alert('brain_meter', {}); } catch { /* best effort: asked again on the next refused turn */ }
    return true;
  }
  /**
   * The website's refused turn (index.mjs, at the website's spend limit) still sends a month alert that is due, and the
   * stop alert when a stop is reached (fix round 2, Codex r2: the owner's $0, or a limit lowered under the website's own
   * spend, is refused before any turn): overBudget's, so it goes once a day or month, shared with WhatsApp's.
   */
  function webAlert() {
    if (webMeterBad()) return;
    const cur = readSpend(now());
    if (!cur.readable) return;
    webMonthAlert(cur, new Set());
    overBudget(cur);
  }
  /**
   * Counts a website request at its most (`micro`) before it is sent. `send`: both counters took it and their new totals
   * stay below the turn's share (`share`, when given). Not sent when the add was refused or threw (its outcome unknown:
   * if it committed it stays counted, never less; the next read sees it), when the store has no atomic add (fail closed),
   * or when the totals it returned reach the share (a stale read let shareGate pass: the request stays counted, never
   * sent). `counted`: the counters hold this request (for the journal, fix round 3, Codex 3); after a throw, when they
   * now hold it on top of the totals read just before the add (one process, nothing runs in between), both read for the
   * day and month the add wrote (`at`), so an add that committed before a Riyadh midnight and threw after it is still
   * journaled (fix round 4, Codex 3). The month alert reads the totals it returned (`once`: webMonthAlert's). Without a
   * store (a teamless brain) the totals live in memory, as WhatsApp's do.
   */
  function countMost(micro, share, once = null) {
    const at = now();
    const p = periodsOf(at);
    let cur;
    if (!team) {
      spend(micro); // in memory; it checks the month alert
      cur = readSpend(now());
    } else {
      if (typeof team.addBrainSpend !== 'function') return { send: false, counted: false };
      const before = readSpend(at);
      try {
        const r = team.addBrainSpend({ day: p.day, month: p.month, micro, by: 'system' });
        // The add counts only when it answers both totals, each holding this request in full and below the counter's cap
        // (a counter at the cap takes part of it): anything else is a refusal (an add that answers nothing counted nothing).
        const took = (v) => Number.isSafeInteger(v) && v >= micro && v < CAP_MICRO;
        if (!r || !took(r.dayMicro) || !took(r.monthMicro)) throw new Error('add_refused');
        cur = { ...p, dayMicro: r.dayMicro, monthMicro: r.monthMicro };
      } catch {
        say({ level: 'error', evt: 'brain.meter_failed', kind: 'write' });
        // Whether it committed: the counters of the add's own day and month (`at`), whatever the clock says now.
        const after = readSpend(at);
        const held = before.readable && after.readable && after.dayMicro >= before.dayMicro + micro && after.monthMicro >= before.monthMicro + micro;
        // A charge that committed before the throw is in the counters: its month alert still goes out.
        const seen = readSpend(now());
        if (seen.readable) webMonthAlert(seen, once);
        return { send: false, counted: held };
      }
      webMonthAlert(cur, once);
    }
    return { send: !(share && reachesShare(cur, share, 0)), counted: true };
  }

  /* ---------------- one model call ---------------- */
  /**
   * One paid request. A runaway stop is checked before it is sent and again after its response is
   * counted: a request that crosses a stop answers `budget` (its alert goes out now), so the turn
   * stops at once and never sends the next round, the backup or the repair. The out gate is checked
   * before it is sent too (`outGate`): an outage opened by another caller meanwhile answers its out
   * code, marked `gated` (nothing was sent, nothing learnt), so the turn ends on the outage path.
   * With a `slot` ('answer' or 'repair') every request sent takes one from the turn's allowance
   * (`ctx.allow[slot]`), whatever comes back; a rate-limit retry only when one is left.
   */
  async function call(model, ctx, messages, toolChoice, acc, { retried = false, noRetry = false, slot = null } = {}) {
    const web = ctx.route === 'web';
    // The website checks its spend counters before spendGate saves anything, on every request as runTurn does on the
    // first (fix round 4, Codex 2): spendGate saves this process's unsaved WhatsApp spend, and that save reads a
    // counter that is not a counter as 0 and writes over it. Not sent.
    if (web && webMeterBad()) return fail('budget');
    if (spendGate()) return fail('budget');
    const held = outGate(ctx);
    if (held) return { ...fail(held), gated: true };
    // While the breaker is open only the half-open trial's own requests go out: a turn whose first request was sent
    // before it opened sends no further round (Codex r12), gated (nothing sent, nothing learnt).
    if (state.breaker.open && (ctx.trial ?? null) !== state.breaker.trial) return { ...fail('down'), gated: true };
    const left = ctx.deadline - now();
    if (left <= 0) return fail('timeout');
    if (slot) ctx.allow[slot] -= 1;
    const body = requestBody({ model, messages, tools: ctx.tools, toolChoice, cacheKey: ctx.cacheKey, safetyId: ctx.safetyId, responseFormat: ctx.responseFormat });
    const payload = JSON.stringify(body);
    // A model the price table does not list has no real maximum (it would be priced as the dearest listed one): not sent,
    // on any route (the website first; WhatsApp, mail and Reach since Part D fix round 2, Codex r2).
    if (!isPriced(model)) {
      say({ level: 'error', evt: 'brain.meter_failed', kind: 'price' });
      return fail('price');
    }
    // The website (route web, T28): this request at its most is in the day and month counters before it is sent, for
    // good (countMost: never given back, whatever comes back); a turn's share is checked first. Not counted: not sent.
    // A spend counter it cannot read was refused above (webMeterBad, before spendGate).
    let most = 0;
    if (web) {
      most = mostMicro(model, boundsOf(payload, body));
      if (ctx.share && shareGate(ctx.share, most, ctx.unsent)) return fail('budget');
      if (!roomFor(most)) return fail('budget');
      const c = countMost(most, ctx.share, ctx.unsent);
      if (!c.send) {
        // Counted and not sent (a stale read let the share pass, or an add that committed and then threw): the journal
        // still carries it, as the counters do (Codex 3).
        if (c.counted && acc) acc.micro += most;
        return fail('budget');
      }
    }
    // Not the website: this request's most is held from here until its response is in (or it failed, or timed out). The
    // outer finally gives it back whatever throws after this line (fix round 2, Codex r2: a throw before the send once
    // left it held for good), and the spend it cost is counted in the same tick, with no await in between.
    const hold = web ? 0 : mostMicro(model, boundsOf(payload, body));
    if (!web && !roomFor(hold)) return fail('budget');
    state.inFlightMicro += hold;
    let started = 0;
    let res = null;
    let text = '';
    let thrown = null;
    let sent = false;
    try {
      started = now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1, Math.min(limits.callMs, left)));
      try {
        sent = true;
        // Never followed (fix round 3, Codex r3): a redirect comes after OpenAI took the POST, and a connect error on the
        // next hop would read as "never sent". Refused here, it throws with no connect code: an unknown outcome.
        res = await fetchImpl(`${baseUrl}${RESPONSES_PATH}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: payload,
          signal: controller.signal,
          redirect: 'error',
        });
        text = await res.text();
      } catch (err) {
        thrown = err;
      } finally {
        clearTimeout(timer);
      }
    } finally {
      state.inFlightMicro -= hold;
    }
    let json = null;
    if (!thrown) { try { json = JSON.parse(text); } catch { json = null; } }
    // The outcome is unknown when the request went out and no HTTP error came back: our timeout, an abort, a reset, a
    // redirect (fix round 3), or a 2xx whose body was lost or cut off. OpenAI may have billed it, so it counts at its most
    // (fix round 2, Codex r2), as the website's always does. An HTTP error (4xx, 5xx) or a connection refused before
    // anything was sent gives the hold back, as before.
    const unknown = sent && (res ? res.status < 400 && (!res.ok || thrown !== null || json === null) : thrown !== null && !neverSent(thrown));
    // The usage the provider reports: the journal's tokens. WhatsApp and email count its cost, as on main; the website
    // counted its most before it was sent and adds nothing now.
    const usage = json ? usageOf(json) : { in: 0, cached: 0, out: 0, reasoning: 0 };
    const micro = web ? most : unknown ? hold : prices.costMicroUsd(model, usage);
    if (acc) {
      for (const k of ['in', 'cached', 'out', 'reasoning']) acc.usage[k] += usage[k];
      acc.micro += micro;
    }
    if (!web) spend(micro);
    let out;
    if (thrown) out = fail(codeFromThrown(thrown));
    else if (!res.ok) out = fail(codeFromHttp(res.status, json));
    else out = json ? parseCompletion(json) : fail('bad_response');
    if (overBudget()) out = fail('budget');
    // An unknown outcome says so, with what it counted (no tokens came back to explain it).
    say({ evt: 'brain.call', route: ctx.route, model, ms: now() - started, code: out.ok ? null : out.code, inTok: usage.in, cachedTok: usage.cached, outTok: usage.out, reasoningTok: usage.reasoning, ...(unknown ? { outcome: 'unknown', usd: micro / 1e6 } : {}) });
    if (!out.ok && out.code === 'rate') {
      noteRate(model);
      const wait = retryAfterMs(res?.headers);
      if (!noRetry && !retried && wait !== null && wait <= limits.rateRetryMaxMs && ctx.deadline - now() > wait && (!slot || ctx.allow[slot] > 0)) {
        await sleep(wait);
        // The retry is a request of its own: as the last answer call of the turn, the model must answer.
        const again = slot === 'answer' && ctx.allow.answer === 1 ? 'none' : toolChoice;
        return call(model, ctx, messages, again, acc, { retried: true, slot });
      }
    }
    return out;
  }

  /* ---------------- tools ---------------- */
  /** Only the arguments the tool's schema knows, without the nulls strict mode sends for "not given". */
  function cleanArgs(name, args) {
    const known = new Set(schemaArgNames(name));
    return Object.fromEntries(Object.entries(args ?? {}).filter(([k, v]) => known.has(k) && v !== null && v !== undefined));
  }
  async function runOne(name, args, ctx) {
    const envelope = {
      chat: {
        chat_id: `${ctx.route}:${ctx.leadId}`,
        metadata: { source: SOURCES[ctx.route], lead_id: ctx.leadId },
        retell_llm_dynamic_variables: { language: ctx.language, locale: ctx.language },
      },
      args,
    };
    const ms = Math.max(0, Math.min(limits.toolMs, ctx.deadline - now()));
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => runTool(name, envelope)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('tool_timeout')), ms); }),
      ]);
      const s = typeof result === 'string' ? result : JSON.stringify(result ?? null);
      return { result: s.slice(0, limits.toolResultChars), ok: true };
    } catch {
      return { result: TOOL_FAILED, ok: false };
    } finally {
      clearTimeout(timer);
    }
  }
  /**
   * Answers every tool call of one response, in the order asked, taking each tool from the turn's allowance
   * (`ctx.allow.tools`, shared with the backup restart). request_human counts too, but it takes its tool
   * first, so the hand-over is never refused while a tool is left (a batch of 6 searches and a hand-over
   * runs the hand-over and 5 searches).
   */
  async function runTools(calls, ctx) {
    const order = [...calls.keys()].sort((a, b) => Number(calls[b].name === HANDOVER_TOOL) - Number(calls[a].name === HANDOVER_TOOL));
    const jobs = new Array(calls.length);
    for (const k of order) {
      const c = calls[k];
      if (!ctx.offered.has(c.name)) {
        say({ evt: 'brain.bad_tool', name: TOOL_NAME_RE.test(c.name) ? c.name : 'unknown' });
        jobs[k] = { id: c.id, name: c.name, args: {}, result: TOOL_NOT_OFFERED, ok: false, ran: false };
        continue;
      }
      const args = cleanArgs(c.name, c.args);
      if (ctx.allow.tools <= 0) {
        jobs[k] = { id: c.id, name: c.name, args, result: TOOL_LIMIT, ok: false, ran: false };
        continue;
      }
      ctx.allow.tools -= 1;
      jobs[k] = runOne(c.name, args, ctx).then((r) => ({ id: c.id, name: c.name, args, result: r.result, ok: r.ok, ran: true }));
    }
    return Promise.all(jobs);
  }

  /* ---------------- one attempt on one model ---------------- */
  /**
   * The repair request (§5.4): the same messages, then the note right after the last user or tool
   * message. With tool rounds that is the last tool message; without, it is the client turn, so the
   * code-made context note (the only message after it) moves just before the client turn.
   */
  function repairMessages(messages) {
    const last = messages.at(-1);
    const base = last?.role === 'system' && messages.at(-2)?.role === 'user' ? [...messages.slice(0, -2), last, messages.at(-2)] : messages;
    return [...base, { role: 'system', content: REPAIR_NOTE }];
  }

  /** One attempt on one model, inside the turn's allowance (`ctx.allow`: answer calls, repair calls, tools). */
  async function attempt(model, ctx, acc) {
    const { allow } = ctx;
    const messages = [...ctx.base];
    const reported = [];
    const results = [];
    let rounds = 0;
    const passes = (text) => {
      const v = guard.checkReply(text, { toolResults: results, earlierReplies: ctx.earlier, siteUrl: cfg.siteUrl });
      for (const h of v.hits) say({ evt: 'brain.guard', leadId: ctx.logLead, kind: h.kind });
      return v.ok;
    };
    while (allow.answer > 0) {
      // The last answer call of the turn (round 4), or no tool left: the model must answer.
      const choice = allow.answer === 1 || allow.tools <= 0 ? 'none' : 'auto';
      const res = await call(model, ctx, messages, choice, acc, { slot: 'answer' });
      rounds += 1;
      if (!res.ok) return res;
      if (res.refusal) return fail('refusal');
      if (res.toolCalls.length) {
        // Tools on the last answer call (round 4, or a retry that became it) leave nothing to answer with.
        if (choice === 'none' || allow.answer <= 0) return fail('bad_response');
        messages.push(assistantMessage(res));
        for (const d of await runTools(res.toolCalls, ctx)) {
          messages.push({ role: 'tool', tool_call_id: d.id, content: d.result });
          reported.push(d);
          if (d.ran) results.push(d.result);
          // A hand-over the model asked for is kept for the turn, so a backup restart still carries it (Codex r13).
          if (d.ran && d.name === HANDOVER_TOOL && ctx.handover && !ctx.handover.includes(d)) ctx.handover.push(d);
        }
        continue;
      }
      if (!res.text) {
        // A chat Bona wrote first (Bona Reach): the prompt says call request_human with kind stop or declined (or
        // privacy, deletion) and say nothing more, so a silence after that call is the answer: dana-wa sends its own
        // closing line. A silence with no such call, or after any other kind, stays bad_response (PR 134 r1).
        // `declined` is silent in any chat (PR 134 r3, Claude P3): outside a reach chat dana-wa reads it as kind other,
        // the ordinary hand-over, which sends its own line; a bad_response would only buy a repair and a backup call.
        const silentKind = (k) => k === 'declined' || (ctx.reach && SILENT_STOP_KINDS.has(k));
        const stopped = [...ctx.handover, ...reported].some((d) => d.ran && d.name === HANDOVER_TOOL && silentKind(d.args?.kind));
        if (stopped) return { ok: true, model, rounds, text: '', calls: reported, repaired: false };
        return fail('bad_response');
      }
      if (passes(res.text)) return { ok: true, model, rounds, text: res.text, calls: reported, repaired: false };
      // One repair call a turn: the draft is dropped (never sent, never stored, never sent back).
      if (allow.repair <= 0) return fail('guard');
      const fix = await call(model, ctx, repairMessages(messages), 'none', acc, { slot: 'repair' });
      if (!fix.ok) return fix;
      if (fix.refusal) return fail('refusal');
      if (fix.toolCalls.length || !fix.text || !passes(fix.text)) return fail('guard');
      return { ok: true, model, rounds, text: fix.text, calls: reported, repaired: true };
    }
    return fail('bad_response');
  }

  /* ---------------- bookkeeping ---------------- */
  function record(entry) {
    const t = now();
    state.turns = [...state.turns.filter((x) => t - x.at < DAY_MS), { at: t, ...entry }].slice(-5000);
  }
  /**
   * The end of the half-open trial (a turn or a classification): down/timeout open the breaker
   * for another 5 min, any answer from the provider closes it, and `undefined` (the trial threw
   * before it learnt anything) or `budget` (a runaway stop ended it, maybe before any request)
   * only frees it, so the next caller tries again.
   */
  function endTrial(code) {
    const b = state.breaker;
    b.trial = false;
    if (code === undefined || code === 'budget' || code === 'price') return;
    if (code === 'down' || code === 'timeout') b.openUntil = now() + limits.breakerOpenMs;
    else { b.open = false; b.fails = []; }
  }
  /**
   * After a turn that called a model: the out state (cleared only by the out trial, `outTrial`), the breaker, the bug count.
   * `own` (T28 fix round 1): the failure is the caller's own, not the provider's (a turn given less time than the brain's
   * own that timed out, or ended before it could try every model): it never counts toward the breaker or /health's 10
   * minutes, and as the half-open trial a down or timeout of its own only frees the trial (nothing learnt).
   */
  function settle(code, wasTrial, outTrial, own = false) {
    const t = now();
    const b = state.breaker;
    if (code === null) {
      clearOutAfter(outTrial);
      // Only the half-open trial closes an open breaker: any other answer while it is open came from a request sent
      // before it opened (Codex r11).
      // ...and only the trial frees its slot: a late answer from before must not let a second trial in (Claude r16).
      if (wasTrial) { b.open = false; b.fails = []; b.trial = false; }
      return;
    }
    if (OUT_CODES.has(code)) enterOut(code);
    // quota and auth hold for the whole key, whoever met them.
    const counts = !own || OUT_CODES.has(code);
    if (counts && (BACKUP_CODES.has(code) || OUT_CODES.has(code))) state.lastFailedAllAt = t;
    if (code === 'bad_response') noteBug();
    if (wasTrial) {
      endTrial(!counts && (code === 'down' || code === 'timeout') ? undefined : code);
      return;
    }
    if (counts && (code === 'down' || code === 'timeout')) {
      b.fails = [...b.fails.filter((x) => t - x < limits.breakerWindowMs), t];
      if (!b.open && b.fails.length >= limits.breakerCount) {
        b.open = true;
        b.openUntil = t + limits.breakerOpenMs;
        tell('brain_out', { code: 'down' });
      }
    }
  }

  /**
   * The conversation so far as chat messages: each row minimised, then clipped to 300 characters (also
   * when the caller did not build the history with historyFromInbox), the newest 3,000 characters, same
   * roles merged.
   */
  function historyMessages(history) {
    const kept = [];
    let size = 0;
    for (const h of [...(Array.isArray(history) ? history : [])].reverse()) {
      const role = h?.role;
      const text = typeof h?.content === 'string' ? h.content.trim() : '';
      if (!text || !['user', 'assistant', 'team'].includes(role)) continue;
      const body = clipChars(minimise(text), ROW_CHARS);
      const content = role === 'team' ? `${TEAM_PREFIX}${body}` : body;
      if (kept.length && size + content.length > limits.historyChars) break;
      size += content.length;
      kept.unshift({ role: role === 'team' ? 'assistant' : role, content });
    }
    const merged = [];
    for (const m of kept) {
      if (merged.at(-1)?.role === m.role) merged.at(-1).content += `\n\n${m.content}`;
      else merged.push({ ...m });
    }
    return merged;
  }

  /**
   * The client's own rows (the history's `user` rows, then this batch), masked as one text (minimiseParts): a
   * number split across two of the client's messages, a reply of ours between them or not, is masked in both
   * pieces (Codex r9). Only the client's rows: an amount in our reply never joins a client's number.
   */
  function clientRows(history, batchParts) {
    const rows = Array.isArray(history) ? history : [];
    const parts = batchParts.map((p) => (typeof p === 'string' ? p : ''));
    const at = rows.flatMap((h, i) => (h?.role === 'user' && typeof h.content === 'string' ? [i] : []));
    const masked = minimiseParts([...at.map((i) => rows[i].content), ...parts]);
    const out = rows.slice();
    at.forEach((i, k) => { out[i] = { ...rows[i], content: masked[k] }; });
    return { history: out, batch: masked.slice(at.length).join('\n') };
  }

  /* ---------------- turn ---------------- */
  async function runTurn(input) {
    const route = input.route;
    if (!configured || !Object.hasOwn(SOURCES, route) || !routeToolNames(route).length) return OFF;
    const language = input.language === 'en' ? 'en' : 'ar';
    const system = promptFor(route, language);
    if (!system) return OFF;
    const leadId = String(input.leadId ?? '');
    const logLead = LEAD_ID_RE.test(leadId) ? leadId : null;
    const started = now();
    // `counted` (micro-USD): what a failed website turn counted (fix round 3, Codex 3: its counters keep it, so its journal
    // line says it too). WhatsApp and email journal a failed turn as main does.
    const end = (out, counted = 0) => {
      const ms = now() - started;
      const failedUsd = route === 'web' ? counted / 1e6 : 0;
      say({ evt: 'brain.turn', leadId: logLead, model: out.ok ? out.model : null, backup: Boolean(out.ok && out.backup), rounds: out.ok ? out.rounds : 0, tools: out.ok ? out.toolCalls.length : 0, ms, usd: out.ok ? out.usd : failedUsd, code: out.ok ? null : out.code });
      record({ ok: out.ok, model: out.ok ? out.model : null, backup: Boolean(out.ok && out.backup), ms, code: out.ok ? null : out.code, repaired: Boolean(out.ok && out.guard?.repaired), in: out.ok ? out.usage.in : 0, cached: out.ok ? out.usage.cached : 0 });
      return out;
    };
    // Gates that make no model call: the runaway stops, `out`, the open breaker, a cooling main model without a backup.
    // The website first checks that its spend counters can be read (fix round 3, Codex 2), before spendGate saves anything.
    if (route === 'web' && webMeterBad()) return end(fail('budget'));
    if (spendGate()) return end(fail('budget'));
    const outCode = outBlocked(started);
    if (outCode) return end(fail(outCode));
    const b = state.breaker;
    if (b.open && (started < b.openUntil || b.trial)) return end(fail('down'));
    let trial = null;
    if (b.open) {
      trial = {};
      b.trial = trial;
    }
    const outTrial = takeOutTrial();
    try {
      return await modelTurn(input, { route, language, system, leadId, logLead, started, end, wasTrial: trial !== null, trial, outTrial });
    } finally {
      // A throw before settle() (a bug of ours, never the provider) frees the trial, so the next
      // turn is the trial again instead of `down` with no call until a restart.
      if (trial && b.trial === trial) endTrial(undefined);
      // settle() has moved `out` on by now (cleared, or another 10 minutes); any other end frees the out trial.
      freeOutTrial(outTrial);
    }
  }

  /** The part of a turn that may call a model, once runTurn's gates passed. */
  async function modelTurn(input, { route, language, system, leadId, logLead, started, end, wasTrial, trial = null, outTrial }) {
    const answerBackup = backupMode === 'answer' && Boolean(models.backup) && models.backup !== models.main;
    const startOnBackup = inCooldown(started);
    if (startOnBackup && !answerBackup) return end(fail('rate'));

    const turnMs = Number.isFinite(input.deadlineMs) && input.deadlineMs > 0 ? Math.min(input.deadlineMs, limits.turnMs) : limits.turnMs;
    // The caller gave the turn less time than the brain's own (the website's 25 s, T28): see settle()'s `own`.
    const shortened = turnMs < limits.turnMs;
    const share = typeof input.spendShare === 'number' && input.spendShare > 0 && input.spendShare < 1 ? input.spendShare : null;
    const offeredTools = toolsFor(route, Array.isArray(input.toolNames) ? input.toolNames : undefined);
    const client = clientRows(input.history, Array.isArray(input.batchParts) ? input.batchParts : [String(input.batchText ?? '')]);
    const ctx = {
      route, language, leadId, logLead, outTrial, trial, share,
      // request_human calls that ran in any attempt of this turn (attempt()): the result always carries them.
      handover: [],
      // A chat Bona Reach opened (turnContext.reach): a stop request may end the turn with no words (attempt()).
      reach: Boolean(input.turnContext?.reach),
      deadline: started + turnMs,
      // The per-turn caps (§2.4), shared by the main attempt and the backup restart.
      allow: { answer: limits.answerCalls, repair: limits.repairCalls, tools: limits.tools },
      // The month-alert levels whose brain.alert_unsent line this turn logged (webMonthAlert: once a message).
      unsent: new Set(),
      tools: offeredTools,
      offered: new Set(offeredTools.map((t) => t.function.name)),
      cacheKey: cacheKey(route, language),
      safetyId: safetyIdentifier(leadId),
      earlier: (Array.isArray(input.earlierReplies) ? input.earlierReplies : []).filter((s) => typeof s === 'string'),
      base: [
        { role: 'system', content: system },
        ...historyMessages(client.history),
        // The batch is masked (clientRows, its messages as parts) before the 4,000-character clip, and never masked
        // again as one joined text, so two of its messages keep their boundary (Codex r12); clientTurn masks the CRM
        // facts before it clips them.
        { role: 'user', content: clientTurn({ batchText: clipChars(client.batch, limits.batchChars), leadFacts: input.leadFacts }) },
        { role: 'system', content: contextNote({ now: started, route, firstReply: Boolean(input.turnContext?.firstReply), autoMode: Boolean(input.autoMode), reach: input.turnContext?.reach ?? null }) },
      ],
    };
    const acc = { usage: { in: 0, cached: 0, out: 0, reasoning: 0 }, micro: 0 };
    let model = startOnBackup ? models.backup : models.main;
    let backup = startOnBackup;
    let res = await attempt(model, ctx, acc);
    // The backup restart gets what is left of the turn: the time, the answer and repair calls, the tools.
    if (!res.ok && !res.gated && BACKUP_CODES.has(res.code) && !backup && answerBackup && ctx.deadline - now() >= limits.backupMinMs && ctx.allow.answer > 0) {
      if (res.code === 'bad_response') noteBug();
      model = models.backup;
      backup = true;
      res = await attempt(model, ctx, acc);
    }
    if (!res.ok) {
      // Stopped by the out gate (another caller opened the outage): no request was sent, so the out state, the
      // breaker and the bug count stay as they are (runTurn's finally frees a breaker trial).
      // A shortened turn's timeout, or its failure before every model was tried (the backup had no time), is its own.
      const own = shortened && (res.code === 'timeout' || (BACKUP_CODES.has(res.code) && !backup && answerBackup));
      if (!res.gated) settle(res.code, wasTrial, outTrial, own);
      return end(fail(res.code), acc.micro);
    }
    settle(null, wasTrial, outTrial);
    state.lastTurnBackup = backup;
    // A hand-over the main model asked for before it failed stays in the backup's result (dana-wa hands over on it).
    const calls = [...ctx.handover.filter((c) => !res.calls.includes(c)), ...res.calls];
    return end({
      ok: true, model, backup, rounds: res.rounds, ms: now() - started, usd: acc.micro / 1e6, usage: acc.usage,
      toolCalls: calls.map(({ id, name, args, result, ok }) => ({ id, name, args, result, ok })),
      messages: retellMessages(calls.filter((c) => c.ran), res.text),
      guard: { repaired: res.repaired },
    });
  }

  async function turn(input = {}) {
    try {
      return await runTurn(input ?? {});
    } catch {
      say({ evt: 'brain.turn', leadId: null, model: null, backup: false, rounds: 0, tools: 0, ms: 0, usd: 0, code: 'bad_response' });
      return fail('bad_response');
    }
  }

  /*
   * One strict-JSON request with no tools and no site facts, on the classifier model, never retried, never on the
   * backup: the mail classifier (DESIGN-brain §7) and Bona Reach's need reader share it. The same gates as a turn (the
   * runaway stops, the out state, the breaker, whose half-open trial this call may be), and it fails closed: `{ value }`
   * only for an answer `parse` accepts, else `{ error: code }`. Never rejects.
   */
  async function structured({ prompt, route, cacheKey, format, user, safetyId, parse }) {
    const b = state.breaker;
    let trial = null;
    let trialCode;
    let outTrial = null;
    try {
      if (!configured || typeof prompt !== 'string' || !prompt.trim()) return { error: 'off' };
      if (spendGate()) return { error: 'budget' };
      const t = now();
      const outCode = outBlocked(t);
      if (outCode) return { error: outCode };
      if (b.open) {
        // Half-open after the 5 min: this call may be the one trial (once email is live, WhatsApp
        // may be quiet for hours; without this every mail would stay listed after a recovery).
        if (t < b.openUntil || b.trial) return { error: 'down' };
        trial = {};
        b.trial = trial;
      }
      outTrial = takeOutTrial(); // the out trial too, the same way
      const ctx = { route, tools: [], cacheKey, responseFormat: format, deadline: t + limits.callMs, outTrial, trial, safetyId };
      const res = await call(models.classify, ctx, [{ role: 'system', content: prompt.trim() }, { role: 'user', content: user }], undefined, null, { noRetry: true });
      trialCode = res.gated ? undefined : res.ok ? null : res.code;
      if (!res.ok) {
        if (OUT_CODES.has(res.code) && !res.gated) enterOut(res.code);
        return { error: res.code };
      }
      if (res.refusal) return { error: 'refusal' };
      let parsed = null;
      try { parsed = JSON.parse(res.text); } catch { parsed = null; }
      const value = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parse(parsed) : null;
      if (!value) return { error: 'bad_response' };
      // Only the out trial's answer ends an outage; one to a request sent before it opened proves nothing.
      if (state.outCode !== null) clearOutAfter(outTrial);
      return { value };
    } catch {
      return { error: 'bad_response' };
    } finally {
      if (trial && b.trial === trial) endTrial(trialCode);
      freeOutTrial(outTrial);
    }
  }

  /* ---------------- the mail classifier (DESIGN-brain §7): no tools, no site facts, fail closed ---------------- */
  async function classify(input = {}) {
    try {
      // Each part is masked before it is clipped, so a phone across a cut leaves no digit.
      const masked = (v) => minimise(String(v ?? ''));
      const user = minimise(`From: ${oneLine(masked(input.fromName), 80)} (${oneLine(masked(input.fromDomain), 120)})\nSubject: ${oneLine(masked(input.subject), 200)}\n\n${clipChars(masked(input.text ?? input.text600), 600)}`);
      const r = await structured({
        prompt: prompts.classify, route: 'classify', cacheKey: 'bona-classify-v1', format: CLASSIFY_FORMAT, user,
        safetyId: typeof input.senderKey === 'string' && input.senderKey ? safetyIdentifier(`mail:${input.senderKey.toLowerCase()}`) : undefined,
        parse: (p) => (CLASSES.has(p.class) && typeof p.wants === 'string' ? { class: p.class, wants: oneLine(p.wants, 120) } : null),
      });
      return r.error ? { error: r.error } : r.value;
    } catch {
      return { error: 'bad_response' };
    }
  }

  /*
   * Bona Reach (lib/reach/need.mjs): what an old TK enquiry asks for. `text` is the enquiry with the name already
   * taken out by the caller; every phone-like run is masked here too (minimise), before the clip. `key` (the phone)
   * only makes the safety id. → `{ need }` (the fields cleaned to the schema: kinds and districts deduplicated and
   * short, amounts in SAR or null, summaries one line of 80) or `{ error }`; an empty enquiry is `empty`, no call.
   */
  async function reachNeed(input = {}) {
    try {
      const text = clipChars(minimise(String(input?.text ?? '')).trim(), REACH_INPUT_CHARS);
      if (!text) return { error: 'empty' };
      const r = await structured({
        prompt: prompts.reach, route: 'reach', cacheKey: 'bona-reach-need-v1', format: REACH_NEED_FORMAT, user: text,
        safetyId: typeof input.key === 'string' && input.key ? safetyIdentifier(`reach:${input.key}`) : undefined,
        parse: reachNeedOf,
      });
      return r.error ? { error: r.error } : { need: r.value };
    } catch {
      return { error: 'bad_response' };
    }
  }

  /* ---------------- the free models probe ($0; T14 runs it every 15 min) ---------------- */
  async function probe() {
    if (!configured) return { ok: false, code: 'off' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limits.callMs);
    let out;
    try {
      const res = await fetchImpl(`${baseUrl}${MODELS_PATH}`, { method: 'GET', headers: { Authorization: `Bearer ${key}` }, signal: controller.signal });
      await res.text().catch(() => '');
      out = res.ok ? { ok: true } : { ok: false, code: codeFromHttp(res.status, null) };
    } catch (err) {
      out = { ok: false, code: codeFromThrown(err) };
    } finally {
      clearTimeout(timer);
    }
    state.lastProbeOk = out.ok;
    // A models list says the key works; it says nothing about credit, so only `auth` clears.
    if (out.ok && state.outCode === 'auth') clearOut();
    if (!out.ok && out.code === 'auth') enterOut('auth');
    say({ evt: 'brain.probe', ok: out.ok, code: out.ok ? null : out.code });
    return out;
  }

  /* ---------------- /health (booleans only) and the owner's Ops rows ---------------- */
  function health() {
    if (!configured) return { configured: false, ok: false, backup: false };
    const t = now();
    const ok = state.outCode === null && !state.breaker.open && state.lastProbeOk !== false && t - state.lastFailedAllAt >= limits.failedWindowMs
      && !stopReached() // a runaway stop answers every turn `budget`; the alert went out with the turn that hit it
      && !state.meterBroken && !state.meterUnreadable; // so does a spend meter that cannot be saved or read (Codex r15)
    return { configured: true, ok, backup: inCooldown(t) || state.lastTurnBackup };
  }
  function ops() {
    if (!configured) return {};
    const t = now();
    const day = state.turns.filter((x) => t - x.at < DAY_MS);
    const good = day.filter((x) => x.ok);
    const turnsByModel = {};
    for (const x of good) turnsByModel[x.model] = (turnsByModel[x.model] ?? 0) + 1;
    const errors = {};
    for (const x of day) if (!x.ok && CODES.includes(x.code)) errors[x.code] = (errors[x.code] ?? 0) + 1;
    const tokens = good.reduce((a, x) => ({ in: a.in + x.in, cached: a.cached + x.cached }), { in: 0, cached: 0 });
    const spent = readSpend(t);
    return {
      turnsByModel,
      backupTurns: good.filter((x) => x.backup).length,
      errors,
      guardRepairs: good.filter((x) => x.repaired).length,
      guardHandovers: day.filter((x) => x.code === 'guard').length,
      cachedRatio: tokens.in ? Math.round((tokens.cached / tokens.in) * 1000) / 1000 : 0,
      // Null while the meter cannot be read (its totals are then only this process's unsaved part): never shown as spend.
      usdToday: spent.readable ? spent.dayMicro / 1e6 : null,
      usdMonth: spent.readable ? spent.monthMicro / 1e6 : null,
      p50Ms: percentile(good.map((x) => x.ms), 50),
      p90Ms: percentile(good.map((x) => x.ms), 90),
      out: state.outCode !== null,
      breaker: state.breaker.open,
      cooldown: inCooldown(t),
    };
  }

  /**
   * The website voice call's prompt (route `call`, lib/webcall.mjs): the session's instructions, built like every
   * route's (the shared top, the voice section, the site facts). Null while the brain is not configured. The brain
   * itself never takes a `call` turn (SOURCES has no `call`).
   */
  function callInstructions(language) {
    if (!configured) return null;
    return promptFor('call', language === 'ar' ? 'ar' : 'en');
  }

  return {
    get configured() { return configured; },
    turn, classify, reachNeed, probe, health, ops, webAlert, spendStop, callInstructions,
  };
}

/** A reach need answer cleaned to the schema, or null when it is not one (an intent or kinds outside the enums). */
function reachNeedOf(p) {
  if (!REACH_INTENTS.includes(p.intent) || !Array.isArray(p.kinds) || !Array.isArray(p.districts)) return null;
  const kinds = [...new Set(p.kinds.filter((k) => REACH_KINDS.includes(k)))];
  const districts = p.districts.filter((d) => typeof d === 'string').map((d) => oneLine(d, 60)).filter(Boolean).slice(0, 5);
  const city = typeof p.city === 'string' ? oneLine(p.city, 60) || null : null;
  const beds = Number.isInteger(p.bedsMin) && p.bedsMin >= 1 && p.bedsMin <= 20 ? p.bedsMin : null;
  return {
    intent: p.intent, kinds, districts, city, budgetMin: sar(p.budgetMin), budgetMax: sar(p.budgetMax), bedsMin: beds,
    summary_en: typeof p.summary_en === 'string' ? oneLine(p.summary_en, 80) : '',
    summary_ar: typeof p.summary_ar === 'string' ? oneLine(p.summary_ar, 80) : '',
  };
}
