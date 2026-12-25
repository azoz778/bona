/**
 * How the dashboard's search compares words (24 Dec 2026). People type a name in either spelling (أحمد / احمد, فاطمة / فاطمه), a number
 * as 05…, +966… or with Arabic digits, and a district without its accents. `fold` brings both sides to one form; it is for comparing
 * only and never stored or shown. No text that was searched for is logged.
 */
const DIGITS = /[٠-٩۰-۹]/g;
const ascii = (c) => String(c.charCodeAt(0) & 15);
/** Marks over and under letters (Latin accents, Arabic vowels, the hamza NFD takes off its letter), the stretching line, direction marks. */
const MARKS = /[\u0300-\u036f\u064b-\u065f\u0670\u0640\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

const plain = (s) => s.normalize('NFD').toLowerCase().replace(MARKS, '').replace(DIGITS, ascii).replace(/ٱ/g, 'ا').replace(/[ىی]/g, 'ي').replace(/ة/g, 'ه').replace(/ک/g, 'ك');

/** The form two spellings of a word share. */
export const fold = (text) => plain(String(text ?? ''));

/** `fold(text)` and, for each of its letters, where it stood in `text` (one place more: its end). */
export function foldMap(text) {
  const from = String(text ?? '');
  let folded = '';
  const at = [];
  for (let i = 0; i < from.length; i += 1) for (const c of plain(from[i])) { folded += c; at.push(i); }
  at.push(from.length);
  return { folded, at };
}

const MAX_WORDS = 8;
/** The words of a search, folded, each once. */
export const wordsOf = (q) => [...new Set(fold(q).split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS);

/** What people put between the digits of a number: spaces, brackets, dots, any dash. */
const BETWEEN = /[\s().+/\p{Pd}]/gu;
const DIGIT_WORD = /^[\d().+/\p{Pd}]*\d[\d().+/\p{Pd}]*$/u;

/**
 * What to look for in a stored number (`966501234567`: country code, no plus) when these digits were typed: as they are, and without
 * the 0 or 00 in front, also in the common `+966 05…`. Empty when it is not a number or shorter than three digits.
 */
export function phoneForms(typed) {
  const digits = fold(typed).replace(BETWEEN, '');
  if (!/^\d{3,}$/.test(digits)) return [];
  const forms = [digits];
  let rest = /^00[1-9]/.test(digits) ? digits.slice(2) : digits;
  if (/^9660[1-9]/.test(rest)) rest = `966${rest.slice(4)}`;
  if (/^0[1-9]\d\d/.test(rest)) rest = rest.slice(1);
  if (rest !== digits) forms.push(rest);
  return forms;
}

/** The last search, taken apart once: SQLite asks per row. */
let last = { q: null, whole: '', words: [], forms: [], wordForms: [], names: [], grouped: [] };
function parsed(q) {
  if (last.q !== q) {
    const words = wordsOf(q);
    const all = fold(q).split(/\s+/).filter(Boolean);
    const digits = all.filter((w) => DIGIT_WORD.test(w));
    const names = words.filter((w) => !DIGIT_WORD.test(w));
    // A name beside a number typed in groups ("Ahmed 050 123 4567"): its groups are one number.
    const grouped = names.length && digits.length > 1 ? phoneForms(digits.join('')) : [];
    last = { q, whole: fold(q).trim(), words, forms: phoneForms(q), wordForms: words.map(phoneForms), names, grouped };
  }
  return last;
}
/**
 * Whether a client answers this search: the number, a record id that holds the whole search, or every word in one of the fields (a word
 * may be the number too). Ids take no single words: nearly every id holds a "2", so "villa 2" would find everybody.
 */
export function matchesPerson(q, fields, phone, ids = []) {
  const { whole, words, forms, wordForms, names, grouped } = parsed(String(q ?? ''));
  const number = String(phone ?? '');
  if (number && forms.some((f) => number.includes(f))) return true;
  if (whole && ids.some((id) => fold(id).includes(whole))) return true;
  const text = fold(fields.filter((f) => f !== null && f !== undefined).join('\n'));
  if (number && grouped.some((f) => number.includes(f)) && names.every((w) => text.includes(w))) return true;
  return words.length > 0 && words.every((w, i) => text.includes(w) || (number !== '' && wordForms[i].some((f) => number.includes(f))));
}
