/**
 * Bona Reach (PR 134 r1-r3): the code stop check of a chat Bona opened. In a reach chat it is the ONLY code check of the
 * client's words (lib/dana-wa.mjs stops the chat with no model call; lib/reach/send.mjs reconcile records it
 * `opted_out` and pauses reach); the live assistant's own list (lib/stop-words.mjs) stays exactly as it is for every
 * other chat, and is never read in a reach chat: its anywhere-in-the-message phrases and short-message bare "stop"
 * take enquiries such as "Stop by the villa" (Codex r3 P1).
 *
 * Narrow on purpose (r2, r3, both reviewers): a false hit ends a real client's chat AND pauses all of reach. A phrase
 * counts only when it is the whole message, after an optional please, or is followed only by me / again / please
 * («لي», «مرة ثانية», «مرة أخرى», «من فضلك», «لو سمحت», «الله يخليك»; «معي» only after «لا تتواصل»), each a whole
 * phrase, never a fragment. So «لا ترسل أراضي، أبغى فيلا» (send me no
 * land, I want a villa), «لا ترسل صور» (no photos) and "wrong number of rooms?" are enquiries, not opt-outs. A bare
 * «توقف», «كفى», «إيقاف» or "stop" counts only alone (after an optional please). «لا تتصل» is not here: it is about calls, not messages. Anything subtler, and every privacy
 * question, is the model's to read (request_human kind stop, deletion or privacy).
 *
 * Two kinds: an opt-out (`stop`) and a deletion request (`deletion`, the global list's deletion phrases under the same
 * rule). Read after lib/stop-words.mjs `normalise` (NFKC, lower case, the Arabic marks and tatweel dropped, the alef,
 * hamza, taa marbuta and alef maqsura forms folded), punctuation as a space.
 */
import { normalise, DATA_PHRASES, matchStopWords } from '../stop-words.mjs';

export const OPT_OUT_PHRASES = Object.freeze([
  'لا ترسل', 'لا ترسلي', 'لا ترسلون', 'لا ترسلوا', 'لا تراسل', 'لا تراسلني', 'لا تراسلوني', 'لا تراسلون',
  'رقم غلط', 'رقم خطا', 'الغاء الاشتراك',
  'take me off your list', 'take me off the list', 'take me off', 'unsubscribe', 'remove me', "don't message", 'dont message', 'do not message',
  'wrong number',
  // r4 (Claude P1): the commonest explicit stops, which the global list caught before r3; the same whole-message rule.
  'stop messaging', 'stop replying', 'stop texting', 'do not contact', 'dont contact', "don't contact",
  'لا ترد', 'لا تتواصل', 'توقف عن الرد', 'وقف الرد',
  // r5 (Codex): "don't reply to me" as whole phrases, never «علي» as a free suffix: «على» folds to «علي», so «لا ترد
  // على علي» (don't reply to Ali) would read as one.
  'لا ترد علي', 'لا ترد عليا', 'لا ترد عليّ',
]);
/**
 * The global list's deletion phrases ("delete my data", «احذف بياناتي» …), read from it so the two never drift: the
 * list is fixed text, matched here once at load, never a client's message.
 */
export const DELETION_PHRASES = Object.freeze(DATA_PHRASES.filter((p) => matchStopWords(p)?.kind === 'deletion'));
/**
 * Please, before or after the phrase: whole courtesy phrases only, never a fragment of one (r5, Codex: «لو» alone made
 * «لو توقف؟», "what if it stops?", an opt-out).
 */
// r6 (Codex): "pls", "plz" and «لو سمحتوا» are whole courtesy words too ("pls stop" is a common explicit stop).
const PLEASE = Object.freeze(['please', 'pls', 'plz', 'لو سمحت', 'لو سمحتي', 'لو سمحتوا', 'من فضلك', 'الله يخليك']);
/** The only other phrases that may follow a phrase: me («لي»), again («مرة ثانية», «مرة أخرى»). */
const AFTER = Object.freeze(['me', 'again', 'لي', 'مرة ثانية', 'مرة أخرى']);
/** "with me", only after «لا تتواصل» (r5: never a free suffix, «لا تتواصل مع علي» is about someone else). */
const AFTER_ONLY = Object.freeze({ 'لا تتواصل': ['معي', 'معاي'] });
/** A word that is an opt-out only as the whole message (after an optional please). */
const BARE = Object.freeze(['توقف', 'توقفوا', 'stop', 'كفى', 'إيقاف']);

const words = (text) => normalise(text).split(/[^\p{L}\p{N}']+/u).map((w) => w.replace(/^'+|'+$/g, '')).filter(Boolean);
const PLEASE_T = PLEASE.map((p) => words(p));
const TRAILERS_T = [...PLEASE_T, ...AFTER.map((p) => words(p))];
/** [phrase words, kind, the trailer phrases allowed after it]. */
const PHRASES = [
  ...OPT_OUT_PHRASES.map((p) => [words(p), 'stop', [...TRAILERS_T, ...(AFTER_ONLY[p] ?? []).map((x) => words(x))]]),
  ...DELETION_PHRASES.map((p) => [words(p), 'deletion', TRAILERS_T]),
];
const BARE_WORDS = new Set(BARE.map((w) => words(w)[0]));

/** Whether `phrase` runs at `i` in `ws`. */
const runsAt = (ws, phrase, i) => i + phrase.length <= ws.length && phrase.every((w, k) => ws[i + k] === w);
/** Whether `ws` from `i` on is nothing but whole phrases of `allowed` (none counts). */
const onlyPhrases = (ws, i, allowed) => i === ws.length || allowed.some((t) => runsAt(ws, t, i) && onlyPhrases(ws, i + t.length, allowed));

/** The kind of a reach chat client's text: 'stop' (an opt-out), 'deletion', or null. Never throws. */
export function reachStopKind(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const ws = words(text);
  if (!ws.length) return null;
  // The phrase (or bare word) starts the message, after nothing but whole courtesy phrases.
  let start = 0;
  for (let p = PLEASE_T.find((t) => runsAt(ws, t, start)); p; p = PLEASE_T.find((t) => runsAt(ws, t, start))) start += p.length;
  // A bare word alone, or followed only by whole courtesy phrases ("stop please", «توقف لو سمحت»).
  if (start < ws.length && BARE_WORDS.has(ws[start]) && onlyPhrases(ws, start + 1, PLEASE_T)) return 'stop';
  for (const [phrase, kind, allowed] of PHRASES) {
    if (runsAt(ws, phrase, start) && onlyPhrases(ws, start + phrase.length, allowed)) return kind;
  }
  return null;
}

/** Whether a client's text in a reach chat says not to be written to, or to delete their data (true / false). */
export function reachOptOut(text) {
  return reachStopKind(text) !== null;
}
