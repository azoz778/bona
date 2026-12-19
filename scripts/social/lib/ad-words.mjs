// Arabic number words for the voice-over of a listing ad.
//
// The voice never reads digits (ElevenLabs may read "11,000,000" in English or digit by
// digit), so a price is spoken from words made here, never typed by hand. The forms are the
// oblique ones that follow "بسعر" / "ابتداءً من" and match everyday Saudi speech
// (مليونين، ألفين، مئتين، عشرين).

const ONES = ['', 'واحد', 'اثنين', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'];
const TEENS = ['عشرة', 'أحد عشر', 'اثني عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const TENS = ['', '', 'عشرين', 'ثلاثين', 'أربعين', 'خمسين', 'ستين', 'سبعين', 'ثمانين', 'تسعين'];
const HUNDREDS = ['', 'مئة', 'مئتين', 'ثلاثمئة', 'أربعمئة', 'خمسمئة', 'ستمئة', 'سبعمئة', 'ثمانمئة', 'تسعمئة'];

/** 1..999 in words; 0 gives ''. */
export function under1000(n) {
  if (!Number.isInteger(n) || n < 0 || n > 999) throw new Error(`under1000: ${n} is out of range`);
  const h = Math.floor(n / 100), r = n % 100;
  const parts = [];
  if (h) parts.push(HUNDREDS[h]);
  if (r) {
    if (r < 10) parts.push(ONES[r]);
    else if (r < 20) parts.push(TEENS[r - 10]);
    else {
      const o = r % 10, t = Math.floor(r / 10);
      parts.push(o ? `${ONES[o]} و${TENS[t]}` : TENS[t]);
    }
  }
  return parts.join(' و');
}

/** A count of a scale word: 1 مليون, 2 مليونين, 3-10 ثلاثة ملايين, 11+ أحد عشر مليون. */
function scaled(count, one, two, plural) {
  if (count === 1) return one;
  if (count === 2) return two;
  // "مئتي ألف", not "مئتين ألف": 200 before a scale word drops its nun.
  const words = count === 200 ? 'مئتي' : under1000(count);
  if (count % 100 >= 3 && count % 100 <= 10) return `${words} ${plural}`;
  return `${words} ${one}`;
}

/** A whole number from 0 to 999,999,999,999 in Arabic words. */
export function arabicNumberWords(n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 999_999_999_999) throw new Error(`arabicNumberWords: ${n} is not a whole number in range`);
  if (n === 0) return 'صفر';
  const billions = Math.floor(n / 1e9);
  const millions = Math.floor((n % 1e9) / 1e6);
  const thousands = Math.floor((n % 1e6) / 1e3);
  const rest = n % 1e3;
  const parts = [];
  if (billions) parts.push(scaled(billions, 'مليار', 'مليارين', 'مليارات'));
  if (millions) parts.push(scaled(millions, 'مليون', 'مليونين', 'ملايين'));
  if (thousands) parts.push(scaled(thousands, 'ألف', 'ألفين', 'آلاف'));
  if (rest) parts.push(under1000(rest));
  return parts.join(' و');
}

const CURRENCY = { SAR: 'ريال', AED: 'درهم', OMR: 'ريال عماني', EUR: 'يورو', USD: 'دولار', GBP: 'جنيه إسترليني' };

/** "أحد عشر مليون ريال" for { amount: 11000000, currency: 'SAR' }. Throws on a missing price. */
export function priceWords(price) {
  if (!price || price.onRequest || !Number.isSafeInteger(price.amount) || price.amount <= 0) {
    throw new Error('priceWords: the listing has no fixed price');
  }
  const cur = CURRENCY[price.currency];
  if (!cur) throw new Error(`priceWords: unknown currency ${price.currency}`);
  return `${arabicNumberWords(price.amount)} ${cur}`;
}

/** "11,000,000" — the on-screen digits, made from the listing, never typed. */
export const priceDigits = (price) => Number(price.amount).toLocaleString('en-US');

/** Arabic name of the currency for the on-screen line under the digits. */
export const currencyLine = (price) => ({ SAR: 'ريال سعودي', AED: 'درهم إماراتي', OMR: 'ريال عماني', EUR: 'يورو', USD: 'دولار أمريكي', GBP: 'جنيه إسترليني' })[price.currency] ?? null;
