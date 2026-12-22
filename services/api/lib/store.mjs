/**
 * In-memory session + call-context store with a 2 hour TTL and a hard entry cap.
 *
 * Chat sessions map our opaque `sessionId` to a Retell `chat_id`; call contexts
 * collect the Cards that `show_property` / `search_properties` produced during a
 * voice call so the widget can render "mentioned properties" live.
 *
 * On the brain (T28, BONA_WEB_CHAT_BRAIN) a session is the conversation itself: its turn
 * `history` (at most 2 x maxTurns rows), the phone the visitor typed (`contactPhone`, kept
 * by code because the model only ever sees [phone]), the Retell-style `meta` its tools
 * read, and `inFlight` (one message at a time). `onDrop(entry, why)` fires once when a
 * session ends ('end'), expires ('expired'), is trimmed by the cap ('trim') or the API shuts down ('restart'), so index.mjs
 * can write the finished chat's transcript (Retell's webhook did that before).
 *
 * Deliberately not persisted: transcripts and leads are the durable artefacts
 * (`~/bona-data/*.jsonl`); a restart simply starts fresh conversations.
 */

import { MAX_TURNS_PER_SESSION } from './budget.mjs';

export const TTL_MS = 2 * 60 * 60 * 1000;
const MAX_CARDS = 12;

export function randomId(bytes = 16) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function createStore({ ttlMs = TTL_MS, now = () => Date.now(), maxEntries = 5000, maxTurns = MAX_TURNS_PER_SESSION, onDrop = null } = {}) {
  const maxHistory = 2 * (Number.isSafeInteger(maxTurns) && maxTurns > 0 ? maxTurns : MAX_TURNS_PER_SESSION);
  /** @type {Map<string, any>} */
  const sessions = new Map();
  /** @type {Map<string, any>} */
  const calls = new Map();
  /** chat_id / call_id → sessionId, so a tool webhook can find its conversation. */
  const byExternal = new Map();

  function expired(entry, t) { return t - entry.touchedAt > ttlMs; }

  /* Every removal goes through these two, so no external key is ever orphaned. */
  function dropSession(sessionId, entry = sessions.get(sessionId), why = 'end') {
    sessions.delete(sessionId);
    if (entry?.chatId) byExternal.delete(entry.chatId);
    byExternal.delete(sessionId);
    if (entry && !entry.dropped) {
      entry.dropped = true;
      // The hook writes a transcript line: a failure there never keeps a session alive or breaks a request.
      if (typeof onDrop === 'function') { try { onDrop(entry, why); } catch { /* best effort */ } }
    }
  }

  function dropCall(callId) {
    calls.delete(callId);
    byExternal.delete(callId);
  }

  /** Evict the oldest entries of `map` until it is back under `maxEntries`. */
  function trim(map, drop) {
    if (map.size <= maxEntries) return;
    const oldest = [...map.entries()].sort((a, b) => a[1].touchedAt - b[1].touchedAt);
    for (const [k, v] of oldest.slice(0, map.size - maxEntries)) drop(k, v);
  }

  function sweep() {
    const t = now();
    for (const [k, v] of sessions) if (expired(v, t)) dropSession(k, v, 'expired');
    for (const [k, v] of calls) if (expired(v, t)) dropCall(k, v);
    trim(sessions, (k, v) => dropSession(k, v, 'trim'));
    trim(calls, dropCall);
    // Belt and braces: a `link()` for a conversation that never opened would otherwise
    // sit here for ever. Anything pointing at nothing goes.
    if (byExternal.size > maxEntries * 2) {
      for (const [k, v] of byExternal) {
        if (!sessions.has(v) && !calls.has(k)) byExternal.delete(k);
        if (byExternal.size <= maxEntries * 2) break;
      }
    }
  }

  function createSession({ chatId, locale = 'en', page = null, greeting = null }) {
    const t = now();
    const sessionId = randomId();
    const entry = {
      sessionId, chatId, locale, page, greeting, createdAt: t, touchedAt: t, cards: [], leadCaptured: false, turns: 0,
      history: [], contactPhone: null, meta: null, inFlight: false,
    };
    sessions.set(sessionId, entry);
    if (chatId) byExternal.set(chatId, sessionId);
    sweep(); // after the insert, so the cap is a cap and not a cap-plus-one
    return entry;
  }

  function getSession(sessionId) {
    const entry = sessions.get(sessionId);
    if (!entry) return null;
    if (expired(entry, now())) { dropSession(sessionId, entry, 'expired'); return null; }
    entry.touchedAt = now();
    return entry;
  }

  /** One turn row of a session's history ({ role, content }), the newest 2 x maxTurns kept. Null when there is no session. */
  function addHistory(sessionId, role, content) {
    const entry = sessions.get(sessionId);
    if (!entry) return null;
    entry.history.push({ role, content: String(content ?? '') });
    if (entry.history.length > maxHistory) entry.history.splice(0, entry.history.length - maxHistory);
    return entry;
  }

  function endSession(sessionId) {
    const entry = sessions.get(sessionId);
    if (!entry) return false;
    dropSession(sessionId, entry, 'end');
    return true;
  }

  /** Shutdown: end every open session with why 'restart' so onDrop writes each transcript once (entry.dropped guards a second call). */
  function dropAll(why = 'restart') {
    for (const [k, v] of [...sessions]) dropSession(k, v, why);
  }

  function createCall({ callId, locale = 'en', page = null }) {
    const t = now();
    const entry = { callId, locale, page, createdAt: t, touchedAt: t, updatedAt: t, cards: [] };
    calls.set(callId, entry);
    byExternal.set(callId, callId);
    sweep();
    return entry;
  }

  function getCall(callId) {
    const entry = calls.get(callId);
    if (!entry) return null;
    if (expired(entry, now())) { dropCall(callId); return null; }
    return entry;
  }

  /** Retell said the call is over (call_ended webhook). Only a call this API minted is marked; unknown ids are ignored.
   *  An entry already expired (TTL from creation) or trimmed never reports `ended` — the browser SDK's own end
   *  detection (peer connection closing, ~2 s when measured) still ends the call; this is the backstop. */
  function endCall(callId) {
    const entry = getCall(callId);
    if (!entry) return null;
    entry.ended = true;
    entry.updatedAt = now();
    return entry;
  }

  /**
   * Record a Card against a chat or call, newest first, de-duplicated by id.
   *
   * `from` (the website voice call only, lib/tools.mjs): the cards follow the homes the AI names (12 Dec 2026: it
   * named 3 homes, the page showed 4). 'search': a search's first rows, on screen at once but only until the AI shows
   * a home itself. 'show': show_property (its prompt has the AI call it for every home it names) or search_units; the
   * first one after a search takes off that search's cards the AI has not shown. A card the AI showed stays.
   */
  function addCard(externalId, card, { from = null } = {}) {
    if (!externalId || !card) return null;
    const t = now();
    let target = calls.get(externalId);
    if (!target) {
      const sessionId = byExternal.get(externalId) ?? externalId;
      target = sessions.get(sessionId);
    }
    if (!target) {
      target = createCall({ callId: externalId });
    }
    if (from === 'search') {
      if (!target.shown?.has(card.id)) (target.fromSearch ??= new Set()).add(card.id);
    } else if (from === 'show') {
      (target.shown ??= new Set()).add(card.id);
      const drop = target.fromSearch;
      target.fromSearch = null;
      if (drop) target.cards = target.cards.filter((c) => !drop.has(c.id) || target.shown.has(c.id));
    }
    target.cards = [card, ...target.cards.filter((c) => c.id !== card.id)].slice(0, MAX_CARDS);
    target.touchedAt = t;
    target.updatedAt = t;
    return target;
  }

  /** The conversation saved a lead; `leadId` (when given) is kept so a website call's Calls row can name it. */
  function markLead(externalId, leadId = null) {
    const sessionId = byExternal.get(externalId) ?? externalId;
    const entry = sessions.get(sessionId) ?? calls.get(externalId);
    if (entry) {
      entry.leadCaptured = true;
      if (typeof leadId === 'string' && leadId) entry.leadId = leadId;
      entry.touchedAt = now();
    }
    return entry ?? null;
  }

  return {
    createSession, getSession, endSession, addHistory, dropAll,
    createCall, getCall, endCall, addCard, markLead, sweep,
    link: (externalId, sessionId) => byExternal.set(externalId, sessionId),
    stats: () => ({ sessions: sessions.size, calls: calls.size, external: byExternal.size }),
  };
}
