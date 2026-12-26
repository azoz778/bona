/**
 * Phone normalisation for lead matching.
 *
 * A WhatsApp jid, a form field and a number Dana heard on a call all spell the same
 * person differently: `+966 59 329 6933`, `0593296933`, `٠٥٩٣٢٩٦٩٣٣`, `00966…`. Leads
 * merge on `phone_e164`, so every spelling has to land on one string — the E.164
 * digits without the plus (`966593296933`), which is also what a WhatsApp jid carries
 * before the `@`.
 *
 * Saudi mobiles get the country code added for the local forms (`05…`, `5…`); every
 * other country is taken as dialled. Anything that cannot be a phone number is `null`
 * — a lead may still be saved on its jid alone.
 */

const ARABIC_INDIC = /[٠-٩۰-۹]/g;

/** Arabic-Indic (٠-٩) and Persian (۰-۹) digits → 0-9. Everything else passes through. */
export function westernDigits(input) {
  return String(input ?? '').replace(ARABIC_INDIC, (d) => {
    const c = d.codePointAt(0);
    return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
  });
}

/**
 * @param {unknown} raw
 * @returns {string|null} E.164 digits (no `+`), 8–15 long, or null
 */
export function normalisePhone(raw) {
  let digits = westernDigits(raw).replace(/\D+/g, '');
  if (!digits) return null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  // '+966 05...' / '009660 5...': country code AND trunk zero typed together -> drop the zero (new input only).
  // '0966 5...' / '0966 05...': one 0 before the country code -> drop it too (no country code starts with 0).
  let m = /^(?:9660|09660?)(5\d{8})$/.exec(digits) || /^0(5\d{8})$/.exec(digits);
  if (m) digits = `966${m[1]}`;
  else if (/^5\d{8}$/.test(digits)) digits = `966${digits}`;
  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
}

/**
 * The stored spellings one number can have, for matching a call to a lead. normalisePhone adds 966 to mobiles only,
 * so a Saudi landline from a form stays as typed ('0110000001') while the phone line records it with 966
 * ('966110000001'): such a landline matches in both forms. Every other number matches only as stored.
 * @param {unknown} digits stored digits (no '+')
 * @returns {string[]} the stored form first; [] for nothing
 */
export function phoneForms(digits) {
  if (typeof digits !== 'string' || !digits) return [];
  let m = /^0(1[1-7]\d{7})$/.exec(digits);
  if (m) return [digits, `966${m[1]}`];
  m = /^966(1[1-7]\d{7})$/.exec(digits);
  if (m) return [digits, `0${m[1]}`];
  return [digits];
}
