import test from 'node:test';
import assert from 'node:assert/strict';
import { westernDigits, normalisePhone, phoneForms } from '../lib/phone.mjs';

test('Arabic-Indic and Persian digits become Western digits, everything else is untouched', () => {
  assert.equal(westernDigits('٠١٢٣٤٥٦٧٨٩'), '0123456789');
  assert.equal(westernDigits('۰۱۲۳۴۵۶۷۸۹'), '0123456789');
  assert.equal(westernDigits('+966 ٥٩ 329'), '+966 59 329');
  assert.equal(westernDigits(''), '');
  assert.equal(westernDigits(null), '');
});

test('every spelling of a Saudi mobile lands on the same 12 digits', () => {
  for (const raw of ['+966 59 329 6933', '0593296933', '593296933', '٠٥٩٣٢٩٦٩٣٣', '00966593296933', '966593296933', '+966-59-329-6933', '(059) 329 6933']) {
    assert.equal(normalisePhone(raw), '966593296933', raw);
  }
});

test('other countries keep their digits, without the plus or the 00', () => {
  assert.equal(normalisePhone('+971501234567'), '971501234567');
  assert.equal(normalisePhone('00971501234567'), '971501234567');
  assert.equal(normalisePhone('+44 20 7946 0958'), '442079460958');
});

test('a number that cannot be a phone is null, never a guess', () => {
  assert.equal(normalisePhone('12'), null);
  assert.equal(normalisePhone(''), null);
  assert.equal(normalisePhone('abc'), null);
  assert.equal(normalisePhone(null), null);
  assert.equal(normalisePhone(undefined), null);
  assert.equal(normalisePhone('1'.repeat(16)), null, 'E.164 tops out at 15 digits');
  assert.equal(normalisePhone('1'.repeat(15)), '1'.repeat(15));
  assert.equal(normalisePhone('12345678'), '12345678', 'eight digits is the floor');
});

test('phoneForms: a Saudi landline matches in its domestic and its 966 form; every other number only as stored', () => {
  assert.deepEqual(phoneForms('0110000001'), ['0110000001', '966110000001']);
  assert.deepEqual(phoneForms('966170000001'), ['966170000001', '0170000001']);
  assert.deepEqual(phoneForms('966500000001'), ['966500000001'], 'a mobile is always stored with 966');
  for (const one of ['0100000001', '966100000001', '0180000001', '447700900123', '011000000']) assert.deepEqual(phoneForms(one), [one], one);
  for (const none of ['', null, undefined, 42]) assert.deepEqual(phoneForms(none), [], String(none));
});

test('country code plus trunk zero (+966 05..., +9660 5..., 009660 5...) lands on the same 12 digits (bona.u10)', () => {
  for (const raw of ['+966 0593296933', '+9660 593296933', '009660 593296933', '966 059 329 6933', '0593296933', '593296933']) {
    assert.equal(normalisePhone(raw), '966593296933', raw);
  }
  assert.equal(normalisePhone('+971 0501234567'), '9710501234567', 'a non-Saudi number stays as typed');
});

test('one 0 before the country code (0966 5..., 0966 05...) lands on the same 12 digits', () => {
  for (const raw of ['0966 59 329 6933', '0966593296933', '0966 059 329 6933', '٠٩٦٦ ٥٩ ٣٢٩ ٦٩٣٣']) assert.equal(normalisePhone(raw), '966593296933', raw);
  assert.equal(normalisePhone('0110000001'), '0110000001', 'a landline stays as typed');
  assert.equal(normalisePhone('0966000001'), '0966000001', 'ten digits are no mobile with a country code');
});
