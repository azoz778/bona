/**
 * PR-BR (PLAN T25; brain/DESIGN-brain.md §11.2): data minimisation before any provider call.
 * Phone shapes, Saudi ID/Iqama numbers, IBANs and email addresses are masked after the digits
 * and the separators inside digit groups are normalised; prices, areas, listing ids and years
 * are left alone. Every number here is an example (+966 50 000 0000 style), never a real one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { minimise, minimiseParts, readable, phonesIn, clipWhole, CLIP_SLACK } from '../lib/brain/minimise.mjs';
import { normalisePhone } from '../lib/phone.mjs';
import { validateEnquiry } from '../lib/enquiry.mjs';
import { cpuMs, assertLinear } from './helpers/time.mjs';

test('phone shapes are masked after Arabic-Indic digits and the separators inside digit groups are normalised', () => {
  for (const [input, want] of [
    ['٠٥٠ ٠٠٠ ٠٠٠٠', '[phone]'],
    ['+966 50 000 0000', '[phone]'],
    ['050-000-0000', '[phone]'],
    ['00966500000000', '[phone]'],
    ['966500000000', '[phone]'],
    ['0500000000', '[phone]'],
    ['50 000 0000', '[phone]'],
    ['(050) 000.0000', '[phone]'],
    ['050 000 0000', '[phone]'],
    ['+44 20 0000 0000', '[phone]'],
    ['my number is 050 000 0000, call me', 'my number is [phone], call me'],
    ['رقمي ٠٥٠٠٠٠٠٠٠٠ اتصل علي', 'رقمي [phone] اتصل علي'],
    ['budget 2,950,000 and 0500000000', 'budget 2,950,000 and [phone]'],
  ]) assert.equal(minimise(input), want, input);
});

test('a Saudi ID/Iqama number, an IBAN (with or without spaces) and an email address are masked', () => {
  assert.equal(minimise('هويتي 1000000001'), 'هويتي [id-number]');
  assert.equal(minimise('iqama 2 000 000 001'), 'iqama [id-number]');
  assert.equal(minimise('IBAN SA00 0000 0000 0000 0000 0000 please'), 'IBAN [iban] please');
  assert.equal(minimise(`SA${'0'.repeat(22)}`), '[iban]');
  assert.equal(minimise('write to name@example.com or sara.k+1@mail.example.com'), 'write to [email] or [email]');
});

test('every realistic Saudi IBAN form is masked: SA + 22 digits with any spaces, dashes, dots or slashes between groups, any case, Arabic-Indic digits', () => {
  const run = '1234567890123456789012'; // 22 example digits, never a real account
  for (const [input, want] of [
    [`SA ${run}`, '[iban]'], // the Codex case: "SA", a space, then all 22 digits as one run
    [`SA${run}`, '[iban]'],
    [`sa${run}`, '[iban]'],
    ['sa12 3456 7890 1234 5678 9012', '[iban]'],
    ['SA 12 3456 7890 1234 5678 9012', '[iban]'],
    ['SA12-3456-7890-1234-5678-9012', '[iban]'],
    ['SA12.3456.7890.1234.5678.9012', '[iban]'],
    ['SA12/3456/7890/1234/5678/9012', '[iban]'],
    ['SA1234 5678 9012 3456 7890 12', '[iban]'],
    ['SA 1234 - 5678 - 9012 - 3456 - 7890 - 12', '[iban]'],
    ['SA١٢ ٣٤٥٦ ٧٨٩٠ ١٢٣٤ ٥٦٧٨ ٩٠١٢', '[iban]'],
    [`الآيبان SA ${run} شكراً`, 'الآيبان [iban] شكراً'],
    [`IBAN:SA${run}.`, 'IBAN:[iban].'],
  ]) assert.equal(minimise(input), want, input);
});

test('any long digit run that could be an account or card number (12+ digits, joined or not) is masked; a price range is not', () => {
  for (const [input, want] of [
    ['1234567890123456789012', '[account-number]'], // an IBAN without its "SA"
    ['account 1234567890123', 'account [account-number]'],
    ['حسابي ١٢٣٤٥٦٧٨٩٠١٢٣٤ بالراجحي', 'حسابي [account-number] بالراجحي'],
    ['card 1111 2222 3333 4444 thanks', 'card [account-number] thanks'],
    ['VISA 1111-2222-3333-4444', 'VISA [account-number]'],
    ['6080 1016 7519 1234 5678 90', '[account-number]'],
  ]) assert.equal(minimise(input), want, input);
  // A phone or ID shape at the start of a run is masked as that, the rest of the run on its own: no digit is left.
  for (const s of ['12 3456 7890 1234 5678 9012', '0512 3456 78 9012 3456 7890']) assert.doesNotMatch(minimise(s), /\d/, s);
  assert.equal(minimise('call 0500000000 12 bedrooms'), 'call [phone] 12 bedrooms', 'a phone then a count: the count stays');
  // (An 11-digit reference is masked as a phone since Codex r23: minimise errs toward masking.)
  assert.equal(minimise('ref 12345678901'), 'ref [phone]');
  for (const s of ['budget 2950000-3100000', 'from 2,950,000 to 31,000,000', 'SAR 12 500 000', '1,234,567,890,123 riyals']) {
    assert.equal(minimise(s), s, s);
  }
});

test('phone digit groups separated by "/" or "_" are joined when the joined run has a phone shape; a slash date or a fraction is not', () => {
  for (const [input, want] of [
    ['055/123/4567', '[phone]'],
    ['+966/55/123/4567', '[phone]'],
    ['055_123_4567', '[phone]'],
    ['call 050 / 000 / 0000 please', 'call [phone] please'],
    ['٠٥٥/١٢٣/٤٥٦٧', '[phone]'],
  ]) assert.equal(minimise(input), want, input);
  for (const s of ['29/11/2026 10:30', '2026/11/29 9:00', 'from 29/11/2026 to 3/12/2026', '2026/2027 12 units', '3/4 bedrooms', 'unit_12_3']) {
    assert.equal(minimise(s), s, s);
  }
});

test('prices, areas, listing and unit ids, years and times are untouched (only the digits become ASCII)', () => {
  for (const s of ['SAR 2,950,000', '3.5 مليون', '12,500 m²', 'BONA-W012', 'BONA-014', '2026', 'B08-19', '10:00–19:00', 'from SAR 995,000',
    'plot of 1,200 sqm', '4 bedrooms, 3 baths', 'Sun 29 Nov 2026']) {
    assert.equal(minimise(s), s, s);
  }
  assert.equal(minimise('٣٫٥ مليون'), '3.5 مليون', 'Arabic-Indic digits become ASCII; the value is kept');
  assert.equal(minimise('٢٬٩٥٠٬٠٠٠ ريال'), '2,950,000 ريال');
});

test('a date is never joined into an ID or a phone (a date plus a time stays as written); a phone next to it is still masked', () => {
  for (const s of ['2026-11-29 10:30', '29-11-2026 10:30', '29.11.2026 10:30', '2026.11.29 9:00', 'from 2026-11-29 to 2026-12-03']) assert.equal(minimise(s), s, s);
  assert.equal(minimise('2026-11-29 0500000000'), '2026-11-29 [phone]');
  assert.equal(minimise('on 29-11-2026 call 050 000 0000'), 'on 29-11-2026 call [phone]');
});

test('a phone glued to a comma is masked: only a group that can be part of a comma price (3 digits after a comma, 1-3 before one) counts as one', () => {
  for (const [input, want] of [
    ['0500000000,0500000001', '[phone],[phone]'],
    ['my number 0500000000,3 bedrooms', 'my number [phone],3 bedrooms'],
    ['+966500000000,2', '[phone],2'],
    ['+966 500 000 000,2', '[phone],2'],
    ['1000000000,2', '[id-number],2'],
    ['budget 2,950,000 and 0500000000,thanks', 'budget 2,950,000 and [phone],thanks'],
  ]) assert.equal(minimise(input), want, input);
  for (const s of ['from 1,500,000 to 2,950,000', 'SAR 12,500,000', '1,234,567,890 riyals']) assert.equal(minimise(s), s, s);
});

test('names stay (booking needs them); anything that is not a string is the empty string', () => {
  assert.equal(minimise('I am Sara Example from Jeddah'), 'I am Sara Example from Jeddah');
  for (const v of [null, undefined, 42, {}, []]) assert.equal(minimise(v), '');
});


/* Codex r2 P0: a separator or a digit form the masks did not know split one number into short groups. */
const DASHES = ['\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2015', '\u2212', '\uFE58', '\uFE63', '\uFF0D', '\u00AD'];
const SPACES = ['\u00A0', '\u202F', '\u2002', '\u2007', '\u2009', '\u205F', '\u3000', '\u1680'];
const INVISIBLE = ['\u200B', '\u200C', '\u200D', '\u2060', '\uFEFF', '\u200E', '\u200F', '\u061C'];
const hex = (s) => [...s].map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`).join(' ');

test('every Unicode dash, hyphen or minus between digit groups joins them: a phone, an IBAN and an ID are masked', () => {
  for (const d of DASHES) {
    assert.equal(minimise(`call 050${d}000${d}0000 please`), 'call [phone] please', hex(d));
    assert.equal(minimise(`call 050 ${d} 000 0000`), 'call [phone]', `spaced ${hex(d)}`);
    assert.equal(minimise(`+966${d}50${d}000${d}0000`), '[phone]', hex(d));
    assert.equal(minimise(`IBAN SA12${d}3456${d}7890${d}1234${d}5678${d}9012 thanks`), 'IBAN [iban] thanks', hex(d));
    assert.equal(minimise(`هويتي 1000${d}000${d}001`), 'هويتي [id-number]', hex(d));
  }
});

test('every Unicode space separator between digit groups joins them: a phone, an IBAN and an ID are masked', () => {
  for (const sp of SPACES) {
    assert.equal(minimise(`call 050${sp}000${sp}0000 please`), 'call [phone] please', hex(sp));
    assert.equal(minimise(`+966${sp}50${sp}000${sp}0000`), '[phone]', hex(sp));
    assert.equal(minimise(`IBAN SA12${sp}3456${sp}7890${sp}1234${sp}5678${sp}9012 thanks`), 'IBAN [iban] thanks', hex(sp));
    assert.equal(minimise(`iqama 2${sp}000${sp}000${sp}001`), 'iqama [id-number]', hex(sp));
  }
});

test('zero-width and direction marks inside or around a number never split it: a phone, an IBAN, an ID and an email are masked', () => {
  for (const z of INVISIBLE) {
    assert.equal(minimise(`call 0500${z}000000 please`), 'call [phone] please', `inside ${hex(z)}`);
    assert.equal(minimise(`call 050${z} ${z}000${z}-${z}0000 please`), 'call [phone] please', `padding a gap ${hex(z)}`);
    assert.equal(minimise(`IBAN SA12${z}3456${z} ${z}7890 1234 5678 9012 thanks`), 'IBAN [iban] thanks', hex(z));
    assert.equal(minimise(`iqama 1000${z}000${z}001`), 'iqama [id-number]', hex(z));
    assert.equal(minimise(`mail na${z}me@example.com`), 'mail [email]', hex(z));
  }
  // Marks that wrap a number stay as written around the mask.
  assert.equal(minimise('\u202A+966 50 000 0000\u202C'), '\u202A[phone]\u202C');
  assert.equal(minimise('\u2066050 000 0000\u2069'), '\u2066[phone]\u2069');
});

test('every decimal digit form (Arabic-Indic, Persian, fullwidth, Devanagari, mathematical) becomes ASCII, so the masks see the number', () => {
  const ar = (s) => s.replace(/\d/g, (d) => String.fromCodePoint(0x0660 + Number(d)));
  const fa = (s) => s.replace(/\d/g, (d) => String.fromCodePoint(0x06F0 + Number(d)));
  const fw = (s) => s.replace(/\d/g, (d) => String.fromCodePoint(0xFF10 + Number(d)));
  const dev = (s) => s.replace(/\d/g, (d) => String.fromCodePoint(0x0966 + Number(d)));
  const math = (s) => s.replace(/\d/g, (d) => String.fromCodePoint(0x1D7CE + Number(d)));
  for (const [input, want] of [
    [ar('050\u2011000\u20110000'), '[phone]'],
    [fa('050 000 0000'), '[phone]'],
    [fw('050\uFF0D000\uFF0D0000'), '[phone]'],
    [dev('0500000000'), '[phone]'],
    [math('050 000 0000'), '[phone]'],
    [`\uFF0B${fw('966 50 000 0000')}`, '[phone]'],
    [`\uFF08${fw('050')}\uFF09 ${fw('000 0000')}`, '[phone]'],
    [`SA${ar('12\u20113456\u20117890\u20111234\u20115678\u20119012')}`, '[iban]'],
    [`id ${fa('1000000001')}`, 'id [id-number]'],
    [`card ${fw('1111 2222 3333 4444')}`, 'card [account-number]'],
  ]) assert.equal(minimise(input), want, hex(input));
  assert.equal(minimise(`unit ${fw('7')}, ${math('3')} rooms, ${dev('12')} m`), 'unit 7, 3 rooms, 12 m', 'a short number is only made ASCII');
});

test('text that is not a number stays exactly as written, whatever its dashes and spaces (only digits become ASCII)', () => {
  for (const s of ['10:00\u201319:00', 'BONA\u2011W012', 'from 29\u201311\u20132026 to 3\u201312\u20132026', '29\u201311\u20132026 10:30', 'SAR\u00A02,950,000',
    'B08\u201119', '3\u00A0\u2013\u00A04 bedrooms', 'Sun\u202F29\u202FNov\u202F2026', 'السعر\u200F 2,950,000 ريال']) {
    assert.equal(minimise(s), s, hex(s));
  }
});

test('a budget range of two thousand-grouped amounts on a dash or a slash stays as written; a 12+ digit run never passes as one', () => {
  for (const s of ['2.950.000 - 3.100.000', 'budget 2950000 / 3100000', '2 950 000 - 3 100 000', '2.950.000/3.100.000', 'SAR 2.950.000 \u2013 3.100.000',
    '2950000 - 3.100.000', 'budget 950.000 - 1.200.000 riyals', 'budget 2950000-3100000']) {
    assert.equal(minimise(s), s, s);
  }
  for (const [input, want] of [
    ['123456789012 - 1000', '[account-number]'],
    ['123.456.789.012 - 3.100.000', '[account-number]'],
    ['1111 2222 3333 - 4444', '[account-number]'],
    ['account 1234567890123 / 5000', 'account [account-number]'],
    ['2.950.000 - 3.100.000 - 4.000.000', '[account-number]'],
    ['2950 / 500000000', '2950 / [phone]'],
    // Thousands groups are a head of 1-3 digits, then exactly 3 digits each: anything else on one dash is no budget range.
    ['2950 000 - 3100 000', '[account-number]'],
    ['32 34 56 78 - 90 12 34', '[account-number]'],
    ['2 9500 000 - 3 100 000', '[account-number]'],
  ]) assert.equal(minimise(input), want, input);
});

test('readable (the reply guard\'s reading) folds every digit, reads every space as a space and every dash as "-", drops format marks, and keeps a combining mark only on a letter', () => {
  assert.equal(readable('٨٥٬٠٠٠ \uFF18\uFF15 \u{1D7F4}'), '85,000 85 8');
  assert.equal(readable('85,000\u200F\u200E\u061C\u200B\u2060\uFEFF\u2066\u2069\u00AD ريال'), '85,000 ريال');
  assert.equal(readable('2\u2009950\u2002000\u00A0SAR'), '2 950 000 SAR');
  assert.equal(readable('B08\u201119 B08\u201319 B08\u221219'), 'B08-19 B08-19 B08-19');
  assert.equal(readable('ريالاً مليوناً'), 'ريالاً مليوناً', 'a tanween on a letter stays');
  assert.equal(readable('8\uFE0F5\u0301,000 ريالاً'), '85,000 ريالاً', 'a mark on a digit goes');
  assert.equal(readable(null), '');
});

/* Codex r6 P0: a separator run longer than 3 characters (") - ") split one phone into short groups that no mask knew. */
test('a phone whose groups sit across any run of up to 6 separators (spaces, dashes, dots, slashes, underscores, parentheses, "+", format marks) is masked', () => {
  for (const [input, want] of [
    ['(050) - 000 - 0000', '[phone]'],
    ['call (050) - 000 - 0000 please', 'call [phone] please'],
    ['( 050 ) - 000 - 0000', '( [phone]'],
    ['0500000000 050  -  000  -  0001', '[phone] [phone]'],
    ['050  -  000  -  0000', '[phone]'],
    ['050 -- 000 -- 0000', '[phone]'],
    ['050 .-. 000 . 0000', '[phone]'],
    ['+966 (50) - 000 - 0000', '[phone]'],
    ['+ 966 ( 50 ) - 000 - 0000', '[phone]'],
    ['+ 44 (113) - 000 - 0000', '[phone]'],
    ['050 + 000 + 0000', '[phone]'],
    ['(050)​ - ‎000⁠ - 0000', '[phone]'],
    ['(٠٥٠) – ٠٠٠ – ٠٠٠٠', '[phone]'],
  ]) assert.equal(minimise(input), want, hex(input));
});

test('a wide separator run joins only into a phone: an ID, an account number or a budget range across one is never made of it', () => {
  for (const s of ['2.950.000  -  3.100.000', '2.012.000  -  3.100.000', '2.950.050  -  3.100.000', '2 950 050  -  3 100 000', 'budget 2950000  -  3100000', '1000  -  000  -  001', 'from 2,950,000  -  3,100,000', '2950000 + 50000 fees',
    'SAR 12 500 000 ( 3 bedrooms )']) {
    assert.equal(minimise(s), s, s);
  }
  assert.equal(minimise('card 1111 2222 3333 4444  -  0500000000'), 'card [account-number]  -  [phone]');
  assert.equal(minimise('call 0500000000  -  12 bedrooms'), 'call [phone]  -  12 bedrooms', 'a count after a phone stays');
});

/* Claude r11 P2: "500.000 - 600.000" was read as the phone 500000600 plus ".000" (and "20.000 - 30.000" as the ID 2000030000). */
test('two amounts written in thousands groups on one dash, slash or "+" stay as written, even when their digits start a phone or an ID shape', () => {
  for (const s of ['budget 500.000 - 600.000 riyals', 'budget 500 000 - 750 000', 'budget 500.000-600.000', 'ميزانيتي 500.000 - 600.000 ريال',
    '500.000  -  600.000', 'budget: 500 000  -  600 000', '500 000 + 600 000', '500 000  /  600 000', '550 000  -  700 000 SAR', '(500 000) - (600 000)',
    'budget 500.000 - 600.000 - 700.000', '500 000 - 600 000 2 bedrooms', 'rent 20.000 - 30.000 a year', '10 000 - 20 000', '15.000-20.000 SAR', 'budget 1.000 - 200.000']) {
    assert.equal(minimise(s), s, s);
  }
  assert.equal(minimise('٥٠٠٫٠٠٠ - ٦٠٠٫٠٠٠'), '500.000 - 600.000', 'Arabic-Indic digits and the Arabic decimal sign: only made ASCII');
  assert.equal(minimise('Budget: 500.000 - 600.000\nPhone: 050 000 0000'), 'Budget: 500.000 - 600.000\nPhone: [phone]', 'the enquiry form text');
  // Still phones: whole amounts, a run that is a phone end to end, a "+", a last group that is no thousands group, an amount that is itself a phone.
  for (const [input, want] of [
    ['500000000 - 500000001', '[phone] - [phone]'],
    ['966 551 - 234 567', '[phone]'],
    ['+966 551 - 234 567', '[phone]'],
    ['call 55 123 - 4567', 'call [phone]'],
    // One group after the dash is no amount, so this 3-3-3 mobile stays masked (and "the 511.615 - 120 sqm flat", its digit shape, with it).
    ['call 512 345 - 678', 'call [phone]'],
    ['551 234 567 - 1 000', '[phone] - 1 000'],
    ['budget 5.000 - 10.000', 'budget [phone]'], // a 9-digit mobile shape end to end: masked (Codex r25)
  ]) assert.equal(minimise(input), want, input);
});

test('a 10-digit run that starts with "00" is no phone shape (a Saudi number starts 0 then 1-9), so no amount tail is read as one; the net still masks 7+ digits starting with 0 (Codex r10)', () => {
  for (const s of ['ref 000 310 0000', 'code 0000000000']) assert.equal(minimise(s), s.replace(/\d[\d ]*\d/, '[phone]'), s);
  assert.equal(minimise('call 0130000000'), 'call [phone]');
  for (const s of ['budget 500.000 - 600.000', '500 000 - 600 000 2 bedrooms', 'rent 20.000 - 30.000 a year']) assert.equal(minimise(s), s, s);
});

/* Codex r7 P0 + Claude r12 F1/F2: a number next to another number or an amount is never split so its tail stays in clear. */
test('a line break starts the next number; a range\'s second amount is read from its start; a cut never splits a number that runs past it (a "+" one, or one after a budget it took)', () => {
  for (const [input, want] of [
    ['+966 50 000 0000\n+44 7700 900000', '[phone]\n[phone]'],
    ['+966 50 000 0000 +44 7700 900000', '[phone] [phone]'],
    ['+966 50 000 0000\n44 7700 900000', '[phone]\n[account-number]'],
    ['ميزانيتي 500.000\n055 123 4567', 'ميزانيتي 500.000\n[phone]'],
    ['budget 500.000\n012 654 3210', 'budget 500.000\n[phone]'],
    ['budget 20.000\n966 55 123 4567', 'budget 20.000\n[phone]'],
    ['- 20.000\n- 55 123 4567', '- 20.000\n- [phone]'],
    ['0500000000\n0511111111', '[phone]\n[phone]'],
  ]) assert.equal(minimise(input), want, input);
  // Same line: the budget may go with the number (errs toward masking), the number never shows.
  for (const [input, num] of [
    ['budget 20.000 - 55 123 4567', '551234567'], ['budget 500.000 - 101 234 5678', '1012345678'],
    ['budget 500 000 - 966 551 - 234 567', '966551234567'], ['شقة - 20.000 - 55 123 4567', '551234567'],
    ['budget 500.000 055 123 4567', '0551234567'], ['budget 500.000 - 550.000 055 123 4567', '0551234567'],
  ]) assert.equal(sevenOf(minimise(input), num), null, input);
  assert.equal(minimise('budget 500.000 - 600.000\n0500000000'), 'budget 500.000 - 600.000\n[phone]');
});

/* Claude r13 F1: a number wrapped across a line break (a plain-text email wraps at 72-76 characters) is one number. */
test('a number a line break splits is still one number, unless a number ended before the break or the next line starts its own', () => {
  for (const [input, want] of [
    ['Please call me on 055 123\n4567', 'Please call me on [phone]'],
    ['+966 55 123 \r\n4567', '[phone]'],
    ['رقمي ٠٥٥ ١٢٣\n٤٥٦٧', 'رقمي [phone]'],
    ['101 234\n5678', '[id-number]'],
    ['account 6080 1016\n7519 2233', 'account [account-number]'],
    // A number ended before the break, or the next line starts one: two numbers (Codex r7, Claude r12 F2).
    ['+966 50 000 0000\n+44 7700 900000', '[phone]\n[phone]'],
    ['ميزانيتي 500.000\n055 123 4567', 'ميزانيتي 500.000\n[phone]'],
    // A phone written in 3-digit groups and wrapped looks like two thousands amounts: masked whole. The cost: two bare
    // thousands budgets on consecutive lines read as one number (errs toward masking).
    ['966 551\n234 567', '[phone]'],
  ]) assert.equal(minimise(input), want, input);
});

/* Codex r8 P0: a "+" phone's longest match took the first group of the number after it. */
test('two phones on one line never leave the second half in clear, whatever joins them', () => {
  for (const [input, num] of [
    ['+966 50 000 0000 / 55 000 0000', '550000000'], ['+966 50 000 0000 - 0500000000', '0500000000'],
    ['+44 20 7946 0958 / 966 55 123 4567', '966551234567'], ['+966 55 123 4567 - 101 234 5678', '1012345678'],
  ]) {
    assert.equal(sevenOf(minimise(input), num), null, input);
    assert.equal(sevenOf(minimise(input), input.replace(/\D/g, '').slice(0, 12)), null, `${input}: the first one too`);
  }
});

/* Claude r13 F2 + F5: a long run of short digit groups, or of letters with no "@", is read in linear time. */
test('a 64 KB message of short digit groups or of letters is minimised quickly', () => {
  for (const [unit, full] of [['0 5 ', 16_384], ['0-5-', 16_384], ['a', 65_536]]) assertLinear(unit, (n) => minimise(unit.repeat(n)), full, 2000);
  const address = cpuMs(() => minimise(`${'a'.repeat(200)}@example.com`));
  assert.ok(address < 2000, `a long address: ${Math.round(address)} ms CPU`);
  assert.equal(minimise('mail sara.example+bona@example.com now'), 'mail [email] now');
});

/* Claude r14 F1: three numbers on one line; Codex r9: a "+" phone a line break splits after 10 digits. */
test('three numbers on one line all go; a found phone the next line completes goes on', () => {
  for (const [input, num] of [
    ['+966 55 123 4567 / 055 123 4567 / 101 234 5678', '1012345678'], ['budget 500.000 - 055 123 4567 - 101 234 5678', '1012345678'],
    ['+966 55 123 4567 / +966 56 111 2223 / 101 234 5678', '1012345678'], ['budget 500.000 055 123 4567 / 101 234 5678', '1012345678'],
  ]) assert.equal(sevenOf(minimise(input), num), null, input);
  assert.equal(minimise('+966 50 000 00\n00'), '[phone]');
  assert.equal(minimise('call +966 50 000 0000\n12 bedrooms please'), 'call [phone]\n12 bedrooms please', 'a count on the next line stays');
});

/* Codex r9: a number split across two of the client's messages. */
test('minimiseParts masks a series as one text: a number split across two parts is masked in both, each part as minimise gives it otherwise', () => {
  assert.deepEqual(minimiseParts(['My number is 050', '000 0000']), ['My number is [phone]', '[phone]']);
  assert.deepEqual(minimiseParts(['رقمي ٠٥٥', '١٢٣ ٤٥٦٧ شكرا']), ['رقمي [phone]', '[phone] شكرا']);
  assert.deepEqual(minimiseParts(['Hi, budget 500.000', 'call 0500000000']), ['Hi, budget 500.000', 'call [phone]']);
  assert.deepEqual(minimiseParts(['villa in Abhur?', '3 bedrooms']), ['villa in Abhur?', '3 bedrooms']);
  assert.deepEqual(minimiseParts([null, 'x 0500000000']), ['', 'x [phone]']);
  for (const t of ['call 0500000000', 'budget 500.000 - 600.000', 'mail a@example.com', '']) assert.deepEqual(minimiseParts([t]), [minimise(t)], t);
});

/* Codex r10: a "+" number of any country wrapped across a line; what a split leaves on its own. */
test('a wrapped "+" number of any country stays one; a 7-digit run starting with 0, or digits a mask left next to it, never stay in clear', () => {
  assert.equal(minimise('+44 7700 900\n001'), '[phone]');
  assert.equal(minimise('call +966 50 000 0000\n12 bedrooms please'), 'call [phone]\n12 bedrooms please', 'a complete Saudi number ends at the break');
  assert.equal(minimise('+966 50 000 0000\n+44 7700 900000'), '[phone]\n[phone]');
  // What a number split elsewhere leaves: never 7 digits starting with 0 (no amount starts with 0).
  assert.equal(minimise('000 0000'), '[phone]');
  assert.equal(minimise('and 000 0000 please'), 'and [phone] please');
  // Amounts and counts stay.
  for (const t of ['551 234 567 - 1 000', 'budget 500 000 - 600 000 2 bedrooms', '2 950 000 SAR', 'call 0500000000  -  12 bedrooms']) assert.equal(minimise(t).includes(t.includes('551') ? '1 000' : t.split(' ').at(-1)), true, t);
});

/* Claude r15: a whole number never takes the next line; two of a client's messages that are each an amount stay two. */
test('a number already whole keeps the next line to itself; two messages that are each a thousands amount stay two amounts', () => {
  assert.equal(minimise('00966551234567\n1 500 000 is my budget'), '[phone]\n1 500 000 is my budget');
  assert.equal(minimise('00966 55 123 4567\n3 bedrooms'), '[phone]\n3 bedrooms');
  assert.equal(minimise('0551234567\n3 bedrooms'), '[phone]\n3 bedrooms');
  assert.equal(minimise('+966 50 000 00\n00'), '[phone]', 'an incomplete one still goes on');
  assert.equal(minimise('+44 7700 900123\n3 bedrooms'), '[phone]\n3 bedrooms', 'a whole foreign mobile keeps the next line too');
  assert.deepEqual(minimiseParts(['ميزانيتي 500.000', '600.000']), ['ميزانيتي 500.000', '600.000']);
  assert.deepEqual(minimiseParts(['budget 1 200 000', '1 500 000 max']), ['budget 1 200 000', '1 500 000 max']);
  assert.deepEqual(minimiseParts(['my number is 055 123', '4567']), ['my number is [phone]', '[phone]'], 'a phone split across two messages still joins');
});

/* Codex r13 P0: a whole phone in dot groups split across two messages is no pair of budgets. */
test('two messages that look like thousands amounts but make a whole clear phone together are that phone', () => {
  assert.deepEqual(minimiseParts(['966.551', '234.567']), ['[phone]', '[phone]']);
  assert.deepEqual(minimiseParts(['call 966 551', '234 567 thanks']), ['call [phone]', '[phone] thanks']);
  assert.deepEqual(minimiseParts(['ميزانيتي 500.000', '600.000']), ['ميزانيتي 500.000', '600.000'], 'two budgets still stay two');
});

/* Claude r16: the net masks only what can be a phone's tail, and a Hijri date is a date. */
test('after a phone the net keeps an amount, an area or a year; a Hijri date is no number; a short tail that is no amount still goes', () => {
  for (const [input, want] of [
    ['رقمي 0551234567 - 500.000 - 600.000', 'رقمي [phone] - 500.000 - 600.000'],
    ['0551234567 - 1500000 riyals', '[phone] - 1500000 riyals'],
    ['+966 55 123 4567 - 1200 sqm', '[phone] - 1200 sqm'],
    ['1012345678 2026', '[id-number] 2026'],
    ['ممكن معاينة يوم 05/06/1447؟', 'ممكن معاينة يوم 05/06/1447؟'],
    ['05/06/1447 0551234567', '05/06/1447 [phone]'],
    ['1447/06/05', '1447/06/05'],
  ]) assert.equal(minimise(input), want, input);
  assertLinear('the net', (n) => minimise('0551234567 12 3456 '.repeat(n)), 3_500, 2000);
});

/* Codex r20 P0: a WhatsApp link carries an international number without its "+". */
test('the number in a WhatsApp link is masked, whatever its country', () => {
  for (const [input, want] of [
    ['Please WhatsApp me at https://wa.me/12025550123', 'Please WhatsApp me at https://wa.me/[phone]'],
    ['wa.me/447700900123 thanks', 'wa.me/[phone] thanks'],
    ['https://api.whatsapp.com/send?phone=966501234567&text=hi', 'https://api.whatsapp.com/send?phone=[phone]&text=hi'],
    ['whatsapp://send?phone=971501234567', 'whatsapp://send?phone=[phone]'],
    ['https://api.whatsapp.com/send?phone=%2B12025550123', 'https://api.whatsapp.com/send?phone=[phone]'],
    ['https://api.whatsapp.com/send?phone=%2b12025550123&text=hi', 'https://api.whatsapp.com/send?phone=[phone]&text=hi'],
    ['https://api.whatsapp.com/send?phone=%2B1%20(202)%20555-0123', 'https://api.whatsapp.com/send?phone=[phone]'],
    ['https://wa.me/1-202-555-0123?text=hi', 'https://wa.me/[phone]?text=hi'],
    ['wa.me/+12025550123', 'wa.me/[phone]'],
  ]) assert.equal(minimise(input), want, input);
  assert.equal(minimise('see bona-real-estate.com/listings/BONA-W012'), 'see bona-real-estate.com/listings/BONA-W012', 'a listing link stays');
});

/* Codex r23 P0: a foreign number written locally (no "+", no 0). */
test('10-11 digits joined as a phone are a phone of another country; two amounts on a dash stay a range', () => {
  for (const [input, want] of [
    ['Please call me at (415) 555-0147', 'Please call me at [phone]'],
    ['my US cell 415-555-0147', 'my US cell [phone]'],
    ['UK 7700 900123', 'UK [phone]'],
    ['budget 50000-150000', 'budget 50000-150000'],
    ['budget 950000 - 3100000', 'budget 950000 - 3100000'],
    ['2.950.000 - 3.100.000', '2.950.000 - 3.100.000'],
    ['budget 500.000 20.000 riyals', 'budget 500.000 20.000 riyals'],
    ['budget 500 000\n25 000 riyals', 'budget 500 000\n25 000 riyals'],
    ['budget 20.000 500.000 riyals', 'budget 20.000 500.000 riyals'],
    ['budget 25 000 500 000', 'budget 25 000 500 000'],
    ['415 555 0147', '[phone]'],
    ['Please call my India mobile 98765-43210', 'Please call my India mobile [phone]'],
    ['98123 - 98456', '[phone]'],
    ['رقمي 55100-1200', 'رقمي [phone]'], // a Saudi mobile in two round groups is still one (Codex r25)
    ['rent 15000-20000 a month', 'rent [id-number] a month'], // an ID shape: masked (errs toward masking)
    ['room 3 - 0551234567', 'room 3 - [phone]'], // a count before a phone stays (Claude r24)
    ['غرف 3 0551234567', 'غرف 3 [phone]'],
    ['budget 50000 - 150000', 'budget 50000 - 150000'],
  ]) assert.equal(minimise(input), want, input);
});

/* Claude r23: a WhatsApp link value typed with spaces; a "+" Saudi number keeps what follows. */
test('a spaced link value falls back to the number rules; a whole "+966" number takes no amount or count after it', () => {
  for (const [input, num] of [['wa.me/44 7700 900123', '447700900123'], ['wa.me/966551234567,وشكرا', '966551234567']]) {
    assert.equal(sevenOf(minimise(input), num), null, input);
  }
  assert.equal(minimise('wa.me/966551234567,وشكرا'), 'wa.me/[phone],وشكرا', 'text glued after the value stays');
  assert.equal(minimise('+966551234567 - 1 500 000'), '[phone] - 1 500 000');
  assert.equal(minimise('+966 55 123 4567 - 3 bedrooms'), '[phone] - 3 bedrooms');
});

/** The first 7-digit run of `num` still readable in `out` (digits only), else null. */
function sevenOf(out, num) {
  const ds = String(out).replace(/\D/g, '');
  for (let k = 0; k + 7 <= num.length; k += 1) if (ds.includes(num.slice(k, k + 7))) return num.slice(k, k + 7);
  return null;
}

test('property: a phone or ID next to a budget (before or after it, on a joiner or a line break) leaves no 7-digit run of the number (Claude r12 F3)', () => {
  const rand = prng(0x5eed);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const AMOUNTS = ['500 000', '500.000', '1 500 000', '20.000', '550 000', '1.000', '120 000', '2.950.000'];
  const JOINERS = [' - ', '-', ' / ', ' + ', '\n', '\n+', ' +', ' – ', '\n- ', '  -  ', ' (', ') - ('];
  const NUMS = ['0551234567', '551234567', '966551234567', '966512345678', '1012345678', '2123456789', '966126543210', '0126543210'];
  const group = (d) => {
    let out = d[0];
    for (let k = 1; k < d.length; k += 1) { if (rand() < 0.3) out += pick([' ', ' ', '-', '.']); out += d[k]; }
    return out;
  };
  const leaks = [];
  for (let t = 0; t < 3000; t += 1) {
    const num = pick(NUMS);
    const g = rand() < 0.5 ? num : group(num);
    const input = rand() < 0.5 ? `budget ${pick(AMOUNTS)}${pick(JOINERS)}${g} thanks` : `call ${g}${pick(JOINERS)}${pick(AMOUNTS)} riyals`;
    if (sevenOf(minimise(input), num)) leaks.push(input);
  }
  assert.deepEqual(leaks.slice(0, 5), [], `${leaks.length} inputs leak`);
});

/** A small deterministic PRNG (mulberry32), so the property test reads the same formats on every run. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('property: hundreds of formats of real-shaped synthetic phones (random groups, separator runs of 0-6, parentheses, format marks) leave no 7-digit run of the number', () => {
  const rand = prng(20261127);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  // Example numbers only (+966 50 000 0000 style; no "19"/"20" inside, so no grouping of them is a date).
  const NUMBERS = [
    ['', '0500000000'], ['', '0551234567'], ['', '500000000'], ['', '966500000000'], ['', '00966500000000'], ['', '0130000000'],
    ['', '0140000000'], ['+', '966500000000'], ['+', '966551234567'], ['+', '966130000000'], ['+', '441130000000'],
  ];
  const SEP = [' ', ' ', ' ', ' ', '　', '-', '-', '–', '‑', '−', '－', '.', '/', '_', '(', ')', '+'];
  const MARKS = ['​', '‎', '‏', '⁠', '﻿', '؜'];
  const run = (n) => {
    let out = '';
    for (let k = 0; k < n; k += 1) out += pick(SEP);
    for (let m = Math.floor(rand() * 3); m > 0; m -= 1) {
      const at = Math.floor(rand() * (out.length + 1));
      out = out.slice(0, at) + pick(MARKS) + out.slice(at);
    }
    return out;
  };
  let cases = 0;
  for (const [plus, digits] of NUMBERS) {
    for (let f = 0; f < 50; f += 1) {
      const groups = [];
      let cur = '';
      for (const d of digits) {
        if (cur && rand() < 0.35) { groups.push(cur); cur = ''; }
        cur += d;
      }
      groups.push(cur);
      const wrap = groups.map(() => rand() < 0.25);
      let text = '';
      groups.forEach((g, k) => {
        if (k > 0) {
          // The whole gap, wrapping parentheses included, is 0-6 separator characters.
          const parens = Number(wrap[k - 1]) + Number(wrap[k]);
          text += run(Math.floor(rand() * (7 - parens)));
        }
        text += wrap[k] ? `(${g})` : g;
      });
      if (plus) text = pick(['+', '+', '(+', '+(', '+ ', '+ (']) + (text.startsWith('(') && rand() < 0.5 ? text.slice(1) : text);
      const input = `call ${text} please`;
      const out = minimise(input);
      for (let k = 0; k + 7 <= digits.length; k += 1) assert.ok(!out.replace(/\D/g, '').includes(digits.slice(k, k + 7)), `${hex(input)} -> ${out}`);
      assert.doesNotMatch(out, /\d/, `${hex(input)} -> ${out}`);
      cases += 1;
    }
  }
  assert.ok(cases >= 500, `${cases} formats`);
  // The negative set: prices, dates, times, counts and ranges stay exactly as written.
  for (const s of ['SAR 2,950,000', 'from 2,950,000 to 3,100,000', '2026-11-29 10:30', '29/11/2026', 'Sun 29 Nov 2026 10:30', '10:00 - 19:00',
    '10:00–19:00', '3 bedrooms 2 baths', '4 bedrooms, 3 baths', '2 - 3 bedrooms', 'budget 2950000 - 3100000', '2.950.000 - 3.100.000',
    'budget 950.000 - 1.200.000 riyals', '2.950.000  -  3.100.000', 'sizes 300 - 450 - 600 sqm', '(2) - (3) - (4) bedrooms', 'plot 1,200 sqm (30 x 40)',
    'BONA-W012', 'B08 - 19', 'floor 3 / 12', '12,500 m²']) {
    assert.equal(minimise(s), s, s);
  }
});

/* ---------------- T28: the website chat keeps the number the model only sees as [phone] ---------------- */

const phoneCount = (x) => (minimiseParts(Array.isArray(x) ? x : [x]).join('').match(/\[phone\]/g) ?? []).length;

test('T28 phonesIn: every span minimise masks as [phone] is captured, as its digits, in order, by the same pass', () => {
  for (const [input, want] of [
    ['٠٥٠ ٠٠٠ ٠٠٠٠', ['0500000000']],
    ['+966 50 000 0000', ['966500000000']],
    ['050-000-0000', ['0500000000']],
    ['00966500000000', ['00966500000000']],
    ['966500000000', ['966500000000']],
    ['50 000 0000', ['500000000']],
    ['(050) 000.0000', ['0500000000']],
    ['+44 20 0000 0000', ['442000000000']],
    ['my number is 050 000 0000, call me', ['0500000000']],
    ['رقمي ٠٥٠٠٠٠٠٠٠٠ اتصل علي', ['0500000000']],
    ['budget 2,950,000 and 0500000000', ['0500000000']],
    ['055/123/4567', ['0551234567']],
    ['wa.me/966500000001', ['966500000001']],
    ['https://api.whatsapp.com/send?phone=%2B1%20(202)%20555-0123', ['12025550123']],
    ['call 0500000000 or +966 50 000 0002 please', ['0500000000', '966500000002']],
  ]) {
    assert.deepEqual(phonesIn(input), want, input);
    assert.equal(phonesIn(input).length, phoneCount(input), `${input}: one capture per [phone]`);
  }
});

test('T28 phonesIn: no IBAN, ID, account number, email, amount, area, listing id, date or year is ever a phone', () => {
  for (const s of [
    'IBAN SA00 0000 0000 0000 0000 0000 please', `SA${'0'.repeat(22)}`, 'هويتي 1000000001', 'iqama 2 000 000 001', 'account 1234567890123',
    'card 1111 2222 3333 4444', 'write to name@example.com', 'SAR 2,950,000', 'budget 2950000-3100000', '2.950.000 - 3.100.000',
    '3.5 مليون', '12,500 m²', 'BONA-W012', 'B08-19', '2026-11-29 10:30', '29/11/2026', '2026', 'room 3', '',
  ]) assert.deepEqual(phonesIn(s), [], s);
  assert.deepEqual(phonesIn(null), []);
  assert.deepEqual(phonesIn(undefined), []);
});

test('T28 phonesIn: a number split across two of the visitor\'s messages is one phone, as minimiseParts masks it', () => {
  assert.deepEqual(phonesIn(['my number is 050', '000 0000']), ['0500000000']);
  assert.equal(phoneCount(['my number is 050', '000 0000']) >= 1, true);
  assert.deepEqual(phonesIn(['hi', 'my number is +966 50 000 0003']), ['966500000003']);
});

test('T28 phonesIn property: a synthetic phone in any separator style is captured whole whenever it is masked', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const seps = [' ', '-', '.', ' - ', '  ', '/', ''];
  for (let k = 0; k < 300; k += 1) {
    const local = `05${rnd(10)}${String(rnd(10_000_000)).padStart(7, '0')}`;
    const groups = [local.slice(0, 3), local.slice(3, 6), local.slice(6)];
    const sep = seps[rnd(seps.length)];
    const text = `${['my number', 'رقمي', 'call me on'][rnd(3)]} ${groups.join(sep)} ${['thanks', 'شكراً', ''][rnd(3)]}`;
    const got = phonesIn(text);
    assert.equal(got.length, phoneCount(text), text);
    assert.deepEqual(got, [local], text);
  }
});

/* ---------------- 26 Dec 2026 (bona.u06.ar.1): "966 05x ..." was read as an account number, and the enquiry had no phone ---------------- */

/** Every way a visitor types the mobile 966550000000. */
const SAUDI_MOBILE_FORMS = [
  // 05..., 5...
  '0550000000', '055 000 0000', '055-000-0000', '(055) 000 0000', '055.000.0000', '550000000', '55 000 0000',
  // 9665..., +9665..., 009665...
  '966550000000', '966 55 000 0000', '+966550000000', '+966 55 000 0000', '00966550000000', '00966 55 000 0000', '00 966 55 000 0000',
  // the country code AND the 0 of 05, with + or 00
  '+9660550000000', '+966 055 000 0000', '+966 (0)55 000 0000', '+966 (0) 55 000 0000', '009660550000000', '00966 055 000 0000', '00966 (0)55 000 0000',
  // the country code AND the 0 of 05, with nothing in front: the fault
  '9660550000000', '966 055 000 0000', '966 0550000000', '9660 550000000', '9660 55 000 0000', '966 0 55 000 0000', '966055 000 0000',
  '966-055-000-0000', '966 - 055 - 000 - 0000', '966.055.000.0000', '966/055/000/0000', '966 (055) 000 0000', '(966) 055 000 0000', '966 (0)55 000 0000',
  '(966)(055)(000)(0000)', '966 05 50 00 00 00', '96605 50 00 00 00', '96605 5000 0000', '966055 0000000', '966055-0000000', '966  055  000  0000',
  '966\u2011055\u2011000\u20110000', '\u200E966 055 000 0000\u200E',
  // a single 0 before the country code
  '0966550000000', '0966 55 000 0000', '0966 055 000 0000', '09660550000000',
  // Arabic-Indic and Persian digits
  '٠٥٥٠٠٠٠٠٠٠', '٥٥٠٠٠٠٠٠٠', '+٩٦٦ ٥٥ ٠٠٠ ٠٠٠٠', '٩٦٦٠٥٥٠٠٠٠٠٠٠', '٩٦٦ ٠٥٥ ٠٠٠ ٠٠٠٠', '٩٦٦-٠٥٥-٠٠٠-٠٠٠٠', '٠٠٩٦٦ ٠٥٥ ٠٠٠ ٠٠٠٠', '٠٩٦٦ ٥٥ ٠٠٠ ٠٠٠٠', '۹۶۶ ۰۵۵ ۰۰۰ ۰۰۰۰',
];

test('966 05x: every way to type a Saudi mobile in the website chat gives the one right number, and the model reads [phone] in its place', () => {
  for (const typed of SAUDI_MOBILE_FORMS) {
    for (const [before, after] of [['', ''], ['my number is ', ', call me'], ['رقمي ', ' اتصل علي'], ['رقمي: ', '.']]) {
      const text = `${before}${typed}${after}`;
      assert.deepEqual(phonesIn(text).map(normalisePhone), ['966550000000'], text);
      const masked = minimise(text);
      assert.ok(masked.includes('[phone]'), `${text} -> ${masked}`);
      assert.equal(/\d/.test(masked), false, `${text} -> ${masked}: no digit of it is left`);
    }
  }
});

test('966 05x: the website form gives the same right number for every one of these forms its own check takes', () => {
  for (const phone of SAUDI_MOBILE_FORMS.filter((t) => !/[/\u2011]/.test(t))) {
    const r = validateEnquiry({ name: 'Sara', phone });
    assert.equal(r.ok && r.enquiry.phone, '966550000000', phone);
  }
  // The rest is refused with a message on the screen, never saved without a number.
  assert.equal(validateEnquiry({ name: 'Sara', phone: '966/055/000/0000' }).ok, false);
});

test('966 05x: a number of another country stays its own number', () => {
  for (const [typed, want] of [
    ['00971 50 000 0000', '971500000000'], ['00971500000000', '971500000000'], ['+971 50 000 0000', '971500000000'],
    ['0020 100 000 0000', '201000000000'], ['+20 100 000 0000', '201000000000'],
    ['+44 7700 900123', '447700900123'], ['0044 7700 900123', '447700900123'],
    ['٠٠٩٧١ ٥٠ ٠٠٠ ٠٠٠٠', '971500000000'],
  ]) assert.deepEqual(phonesIn(`رقمي ${typed}`).map(normalisePhone), [want], typed);
});

test('966 05x: one number split across two messages or two lines is one phone', () => {
  for (const parts of [
    ['my number is 966 055', '000 0000'], ['966 055 000', '0000'], ['966', '055 000 0000'], ['رقمي ٩٦٦٠', '٥٥٠٠٠٠٠٠٠'],
    ['966 055 000\n0000'],
  ]) assert.deepEqual(phonesIn(parts).map(normalisePhone), ['966550000000'], JSON.stringify(parts));
});

test('966 05x: a number one or two digits short never takes them from the next message (the answer to "how many bedrooms?")', () => {
  for (const [parts, kept, masked] of [
    [['966 055 000 000', '3'], '966055000000', ['[phone]', '3']],
    [['966 055 000 00', '10 pm works'], '96605500000', ['[phone]', '10 pm works']],
    [['966 055 000 000\n3 bedrooms'], '966055000000', ['[phone]\n3 bedrooms']],
    [['0966 55 000 000', '3'], null, ['[account-number]', '[account-number]']], // as on main
    [['966 055 000 0', '500 sqm'], null, ['[account-number]', '[account-number] sqm']],
  ]) {
    assert.deepEqual(phonesIn(parts), kept ? [kept] : [], `${JSON.stringify(parts)}: kept as typed, for staff to see`);
    assert.deepEqual(minimiseParts(parts), masked, JSON.stringify(parts));
  }
});

test('966 05x: what stands beside the number is never read into it', () => {
  for (const [text, want] of [
    ['966 055 000 0000 3 bedrooms', ['966550000000']],
    ['966 055 000 0000\n3 bedrooms', ['966550000000']],
    ['+966 055 000 0000 3 bedrooms', ['966550000000']], // was 96605500000003, nobody's number
    ['3 966 055 000 0000', ['966550000000']],
    ['1500000 9660550000000', ['966550000000']],
    ['966 055 000 0000 - 500.000', ['966550000000']],
    ['966 055 000 0000 / 966 055 000 0001', ['966550000000', '966550000001']],
    ['055 000 0001 / 966 055 000 0000', ['966550000001', '966550000000']],
    // The old number, then the new one: the last is the one the chat keeps (Codex C1).
    ['966 055 000 0000 / 055 000 0001', ['966550000000', '966550000001']],
    ['966 055 000 0000 - 966 55 000 0001', ['966550000000', '966550000001']],
    ['966 055 000 0000 / 3 / 0550000001', ['966550000000', '966550000001']],
    ['966 055 000 0000 / 00966 55 000 0001', ['966550000000', '966550000001']],
    ['966 055 000 0000 / 55 000 0001', ['966550000000', '966550000001']],
    ['966 055 000 0000 / 00971 50 046 0502', ['966550000000', '971500460502']],
    ['966 055 000 0000 / 966 055 000 0001 / 055 000 0002', ['966550000000', '966550000001', '966550000002']],
    ['966 055 000 0000 / 500.000 150', ['966550000000']], // a price and an area, not 500000150
    ['966 055 000 0000 / 055 000 00', ['966550000000']], // the second one is no whole number: the first one stays the last
    ['966 055 000 0000 / 0380 0000 0055 1234 5678 90', ['966550000000']], // an IBAN without its SA
    // The budget after the second number is not its end, in the same line or in the next message (Codex r2 C2).
    ['966 055 000 0000 / 055 000 0512\n500000 SAR', ['966550000000', '966550000512']],
    // Equal gaps on both sides: nothing is guessed, and nothing is read from the middle of it either.
    ['966 055 000 0966 550000 150', []],
    // Too short, then the right one: read on from the right one.
    ['966 055 100 / 0966 055 000 0001', ['966550000001']],
    // A whole number with a group that starts like a mobile, then a price: the price is not its end (Codex C2, Claude C3).
    ['966 055 000 0966 / 550000 / 150', ['966550000966']],
    ['966 055 050 0000 - 500.000', ['966550500000']],
    ['966 055 000 0512 / 345678', ['966550000512']],
    ['Sara,28,9660550000000', ['966550000000']], // a list, not a price (Claude C2)
    ['9660550000000 +44 7700 900123', ['966550000000', '447700900123']],
    ['966055-1234567', ['966551234567']], // was read as a price range: no number at all
    // Two digits short, then the right number: its "05" is never taken for the missing end of the first one (966551000005 is nobody's).
    ['966 055 100 00, 05 5000 0001', ['96605510000', '966550000001']],
    ['966 055 100 00 / 05 5000 0001', [null]],
    // The last number is the one the chat keeps (index.mjs contactPhone).
    ['055 000 000 0 966 055 000 0001', ['966550000001']],
  ]) assert.deepEqual(phonesIn(text).map(normalisePhone), want, text);
});

test('966 05x: an account, a card, an IBAN, an ID, an amount or a date with these digits in it is still no phone', () => {
  for (const text of [
    '1234 9660 5123 4567', 'card 4000 0966 0512 3456', // cards, in fours
    '96605123456789012', '9660512345678901', '19660550000000', '0009660512345678901', // one long run that only starts or ends like it
    'SA96 6055 0000 0000 0000 0000 00', '1096605500', // an IBAN; an ID
    '5,966 05', '966,055,000', '9,660 - 550,000', '96605', '966 05', '2026-12-26 09:30',
  ]) assert.deepEqual(phonesIn(text), [], text);
});

test('966 05x privacy: what the masks hid before the repair they hide after it, character for character; only the label is another one', () => {
  // The masks of main db82986e, recorded before the repair, with the label the number now has.
  for (const [text, want] of [
    ['9660550000000', '[phone]'],
    ['call 966 055 000 0000 now', 'call [phone] now'],
    ['966 055 000 0000 3 bedrooms', '[phone] bedrooms'],
    ['966 055 000 0000\n3 bedrooms', '[phone] bedrooms'],
    ['966 055 000 0000 - 500.000 SAR', '[phone] SAR'],
    ['966 055 000 0000 / 966 055 000 0001', '[phone]'],
    ['+966 055 000 0000 3 bedrooms', '[phone] bedrooms'],
    ['3 966 055 000 0000', '[phone]'],
    ['96605 1234 5678 9012', '[phone]'], // 17 digits: no tail of it comes into the clear
    ['1500000 9660550000000', '[phone]'],
    ['966  -  055 000 0000', '966  -  [phone]'], // read right before the repair: nothing changes
    ['055 000 0001 / 966 055 000 0000', '[phone] / [phone]'],
    ['1234 9660 5123 4567', '[account-number]'],
    ['account 1234567890123', 'account [account-number]'],
    ['budget 2950000-3100000', 'budget 2950000-3100000'],
    ['966 - 0550000000', '[phone]'],
  ]) assert.equal(minimise(text), want, text);
  // The only text that is hidden more: digits of the number itself that stood in the clear ("[phone] 00", and all of "966055-1234567", read as a price range).
  assert.equal(minimise('96605 50 00 00 00'), '[phone]');
  assert.equal(minimise('call 966055-1234567 now'), 'call [phone] now');
});

test('966 05x: the search for it reads a very long run of short groups in linear time', () => {
  for (const unit of ['966 05 ', '9 6 6 0 5 ', '9660550000000 ', '96605 50 00 00 00, ']) assertLinear(unit, (n) => phonesIn(unit.repeat(n)), 8_192, 2000);
});

/* ---------------- T28 fix round 4 (Codex 5): the website's cut never splits what the masks hide ---------------- */

/** What minimise() leaves in clear: the text with every mask taken out. */
const clearOf = (masked) => masked.replace(/\[(?:phone|email|iban|id-number|account-number)\]/g, '');

test('T28 fix round 4 (Codex 5): clipWhole keeps a phone, an email or an IBAN across the cut whole (masked, and read whole by phonesIn), so no piece of one is in clear; a text within the limit is as it was', () => {
  const head = 'a'.repeat(1985) + ' call me ';
  const text = `${head}+966 50 000 0042 please`;
  // The old cut (asText: slice at 2,000) left "+966 5" in clear, and phonesIn found nothing.
  assert.equal(clearOf(minimise(text.slice(0, 2000))).endsWith('+966 5'), true, 'the fixture: the old cut leaks a piece');
  const kept = clipWhole(text, 2000);
  assert.equal(kept, `${head}+966 50 000 0042`, 'the number is kept whole, the rest after it is cut');
  assert.equal(minimise(kept).endsWith('call me [phone]'), true);
  assert.deepEqual(phonesIn(kept), ['966500000042']);
  for (const [label, detail, mask] of [
    ['email', 'sara.example@example.com', '[email]'],
    ['IBAN', 'SA03 8000 0000 6080 1016 7519', '[iban]'],
    ['Arabic-Indic digits', '٠٥٠ ٠٠٠ ٠٠٤٣', '[phone]'],
  ]) {
    const t = `${'b'.repeat(1990)} ${detail} and more`;
    const c = clipWhole(t, 2000);
    assert.equal(c, `${'b'.repeat(1990)} ${detail}`, `${label}: kept whole, in its own characters`);
    assert.equal(minimise(c).endsWith(mask), true, label);
  }
  assert.equal(clipWhole('short text, +966 50 000 0042', 2000), 'short text, +966 50 000 0042', 'within the limit: as it was');
  assert.equal(clipWhole('x'.repeat(2000), 2000).length, 2000);
  assert.equal(clipWhole(42, 2000), '');
});

test('T28 fix round 4 (Codex 5): clipWhole cuts before a masked run that ends more than CLIP_SLACK past the cut (none of it is kept), never inside a surrogate pair, and at every cut point leaves nothing the whole text masks in clear', () => {
  const run = '1'.repeat(400); // one account-number run, longer than the slack
  const t = `${'y'.repeat(1990)} ${run} tail`;
  assert.equal(clipWhole(t, 2000), `${'y'.repeat(1990)} `, 'cut before the run');
  assert.ok(CLIP_SLACK >= 100, 'a phone with its separators fits the slack');
  // A surrogate pair (an astral letter, or a mathematical digit) is never split.
  const astral = `${'z'.repeat(1999)}𝒜 end`;
  assert.equal(clipWhole(astral, 2000), 'z'.repeat(1999));
  // Every cut point over a text of every kind of detail (mathematical digits included): nothing masked is ever in clear.
  const s = `${'x'.repeat(40)} my number +966 50 000 0042, email sara.example@example.com, iban SA03 8000 0000 6080 1016 7519, local ٠٥٠ ٠٠٠ ٠٠٤٣ and 𝟎𝟓𝟎𝟎𝟎𝟎𝟎𝟎𝟒𝟒 end`;
  assert.equal(/[0-9@]/.test(clearOf(minimise(s))), false, 'the fixture: every digit and @ of it is masked whole');
  for (let max = 1; max < s.length; max += 1) {
    const c = clipWhole(s, max);
    assert.ok(s.startsWith(c), `cut ${max}: a prefix of the text`);
    assert.ok(c.length <= max + CLIP_SLACK, `cut ${max}: within the slack`);
    assert.equal(/[0-9@\u{1D7CE}-\u{1D7FF}٠-٩]/u.test(clearOf(minimise(c))), false, `cut ${max}: nothing in clear (${JSON.stringify(c.slice(-24))})`);
  }
});

test('T28 fix round 5 (Codex r4 Low): clipWhole measures the slack on the text\'s own span end (a supplementary-plane digit is two UTF-16 units): a run of mathematical digits across the cut is kept whole only when it ends within max + slack, and the result is never longer than that', () => {
  const head = `${'a'.repeat(1997)} `; // the run starts at 1,998
  const long = `${head}${'𝟏'.repeat(150)} end`; // 150 digits: 150 ASCII units, 300 of the text's own
  assert.equal(clipWhole(long, 2000), head, 'ends 298 units past the cut: cut off before it');
  const short = `${head}${'𝟏'.repeat(60)} end`; // 120 units: ends 118 past the cut
  const kept = clipWhole(short, 2000);
  assert.equal(kept, `${head}${'𝟏'.repeat(60)}`, 'kept whole');
  assert.equal(minimise(kept).endsWith('[account-number]'), true);
  for (let n = 12; n <= 160; n += 1) { // 12 digits and more: an account-number run, masked whole
    const t = `${head}${'𝟏'.repeat(n)} end`;
    assert.equal(minimise(t).includes('[account-number] end'), true, `the fixture: ${n} digits are masked`);
    for (const max of [1998, 1999, 2000, 2050]) {
      const c = clipWhole(t, max);
      assert.ok(c.length <= max + CLIP_SLACK, `${n} digits, cut ${max}: ${c.length} units`);
      assert.equal(/[0-9\u{1D7CE}-\u{1D7FF}]/u.test(clearOf(minimise(c))), false, `${n} digits, cut ${max}: nothing in clear`);
    }
  }
});

test('T28 fix round 5 (Claude r4 Low): clipWhole\'s check moves the cut back when the kept text, masked on its own, would show part of what the whole text hides (a digit run read another way once cut): nothing of the run is kept', () => {
  const head = `${'Numbers I wrote down: '.padEnd(1980, '.')} `;
  const t = `${head}0062004208 2026-5-1442+966 50 222 6824 thanks`;
  assert.equal(t.indexOf('2026-5-1') + 8, 2000, 'the fixture: the cut falls right after "2026-5-1", inside no span');
  assert.equal(minimise(t).slice(head.length), '[phone]-1442[phone] thanks', 'the whole text hides "0062004208 2026-5" as one number');
  assert.equal(minimise(t.slice(0, 2000)).slice(head.length), '[phone] 2026-5-1', 'the plain cut, masked alone, shows "2026-5" of it');
  const kept = clipWhole(t, 2000);
  assert.equal(kept, head, 'the cut moves back to the start of that run');
  assert.equal(/\d/.test(minimise(kept)), false);
});

test('crafted text of dates or of U+2029-joined digits is masked in linear time (u06.ai.2)', () => {
  // 200 rows x 8,000 chars, as brain inboxTurn joins them: the old date scan and run copies needed minutes.
  for (const [label, row] of [['dates', '1/1/2026 '.repeat(888)], ['U+2029-joined digits', '3\u2029'.repeat(4000)]]) {
    assertLinear(label, (rows) => {
      const out = minimiseParts(Array.from({ length: rows }, () => row));
      assert.equal(out.length, rows);
    }, 200, 6_000);
  }
  // the masks themselves stay: dates are left alone, the long digit run is one account number
  assert.equal(minimise('visit 1/1/2026 or 3/4/2027'), 'visit 1/1/2026 or 3/4/2027');
});
