// Room / subject vocabulary used to generate bilingual alt text for every image.
// alt = `${room.en} — ${title.en}` / `${room.ar} — ${title.ar}`
// services/intake/brochure_pdf.py keeps a copy of these labels in this order (a test checks they match).
export const ROOMS = {
  exterior: { en: 'Exterior', ar: 'الواجهة الخارجية' },
  facade_night: { en: 'Façade at night', ar: 'الواجهة ليلاً' },
  entrance: { en: 'Entrance', ar: 'المدخل' },
  pool: { en: 'Swimming pool', ar: 'المسبح' },
  pool_night: { en: 'Pool at night', ar: 'المسبح ليلاً' },
  indoor_pool: { en: 'Indoor pool', ar: 'المسبح الداخلي' },
  rooftop_pool: { en: 'Rooftop pool', ar: 'مسبح السطح' },
  sea: { en: 'Sea view', ar: 'إطلالة على البحر' },
  beach: { en: 'Private beach', ar: 'الشاطئ الخاص' },
  aerial: { en: 'Aerial view', ar: 'منظر جوي' },
  living: { en: 'Living room', ar: 'غرفة المعيشة' },
  majlis: { en: 'Reception salon', ar: 'المجلس' },
  dining: { en: 'Dining room', ar: 'غرفة الطعام' },
  kitchen: { en: 'Kitchen', ar: 'المطبخ' },
  bedroom: { en: 'Bedroom', ar: 'غرفة النوم' },
  master: { en: 'Master suite', ar: 'الجناح الرئيسي' },
  bathroom: { en: 'Bathroom', ar: 'الحمام' },
  terrace: { en: 'Terrace', ar: 'التراس' },
  roof_terrace: { en: 'Roof terrace', ar: 'التراس العلوي' }, // only when the source says roof: see saysRoof below
  balcony: { en: 'Balcony', ar: 'الشرفة' },
  staircase: { en: 'Staircase', ar: 'الدرج' },
  garden: { en: 'Garden', ar: 'الحديقة' },
  courtyard: { en: 'Courtyard', ar: 'الفناء الداخلي' },
  grounds: { en: 'Grounds', ar: 'الحدائق المحيطة' },
  view: { en: 'View', ar: 'الإطلالة' },
  skyline: { en: 'City skyline', ar: 'أفق المدينة' },
  lobby: { en: 'Lobby', ar: 'البهو' },
  lounge: { en: 'Lounge', ar: 'الصالة' },
  bar: { en: 'Bar lounge', ar: 'صالة البار' },
  gym: { en: 'Gym', ar: 'النادي الرياضي' },
  spa: { en: 'Spa', ar: 'السبا' },
  cinema: { en: 'Private cinema', ar: 'السينما الخاصة' },
  tennis: { en: 'Tennis court', ar: 'ملعب التنس' },
  golf: { en: 'Golf course', ar: 'ملعب الجولف' },
  car_lift: { en: 'Sky car lift', ar: 'مصعد السيارات' },
  cafe: { en: 'Café terrace', ar: 'تراس المقهى' },
  event_hall: { en: 'Event hall', ar: 'قاعة المناسبات' },
  study: { en: 'Study', ar: 'المكتب' },
  gallery: { en: 'Gallery', ar: 'الرواق' },
  winter_garden: { en: 'Winter garden', ar: 'الحديقة الشتوية' },
  hall: { en: 'Great hall', ar: 'القاعة الكبرى' },
  tower: { en: 'The tower', ar: 'البرج' },
  render: { en: "Artist's impression", ar: 'تصور معماري' },
  parking: { en: 'Covered parking', ar: 'المواقف المغطاة' },
  plot_map: { en: "Map drawing of the plot's location", ar: 'خريطة مرسومة لموقع القطعة' },
  plot_map_wide: { en: 'Map drawing of the surrounding area', ar: 'خريطة مرسومة للمنطقة المحيطة' },
};

// `roof_terrace` is for a terrace the source itself puts on the roof; any other terrace is `terrace`. Until
// 14 Dec 2026 `terrace` said "Roof terrace" for every terrace. The words that count: English roof / rooftop /
// roof-top / roof top (not "roofing" or "waterproof"); Arabic سطح / أسطح (or اسطح) and the loanword روف, as whole
// words with their usual prefixes and the endings ه / ها (السطح، بالسطح، وفي السطح، سطحها، الروف). Not مسطح /
// مسطحات ("built-up area", in almost every Saudi brochure) or معروف, which only contain the letters, and not
// سطح البحر (sea level).
const ROOF_EN = /\broof(?:[\s-]?tops?|s)?\b/i;
const AR_MARKS = /[\u0610-\u061A\u0640\u064B-\u065F\u0670]/g; // vowel marks, Quranic marks and tatweel
const AR_WORDS = /[\u0621-\u063A\u0641-\u064A\u0671-\u06D3]+/g;
const AR_ROOF = /^[وف]?(?:[بكل]?ال|لل|[بل])?(?:[أا]?سطح|روف)(?:ه|ها)?$/;
const AR_ROOF_LETTERS = /سطح|روف/; // a cheap first look, so a long text without them is not split into words
// سطح is also "surface": سطح البحر is sea level ("130 m above sea level"), سطح الأرض the ground. Not a roof.
const AR_SURFACE_OF = new Set(['البحر', 'الأرض', 'الارض', 'الماء', 'المياه']);

/** Does any of these texts (the brochure's text layer, its pages, the caption ...) say "roof"? Non-strings are skipped. */
export function saysRoof(texts) {
  return (texts ?? []).some((t) => {
    if (typeof t !== 'string' || !t) return false;
    if (ROOF_EN.test(t)) return true;
    const plain = t.replace(AR_MARKS, '');
    if (!AR_ROOF_LETTERS.test(plain)) return false;
    const words = plain.match(AR_WORDS) ?? [];
    return words.some((w, i) => AR_ROOF.test(w) && !AR_SURFACE_OF.has(words[i + 1]));
  });
}

/** The room key a picked photo keeps: `roof_terrace` becomes `terrace` unless the source says roof (saysRoof). */
export function terraceKey(room, roofSaid) {
  return room === 'roof_terrace' && !roofSaid ? 'terrace' : room;
}
