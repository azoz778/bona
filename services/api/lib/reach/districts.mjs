/**
 * Bona Reach (2026-12-11 owner order; PR 1): one district however a TK lead or a listing spells it.
 *
 * TK leads write their area by hand, in Arabic or English, with or without the article ("Al Shati", "Shati",
 * "الشاطئ", "حي الشاطئ", "Al-Shati District", "Al Shati 1"). Bona's listings carry `location.district` as an
 * {en, ar} pair, sometimes of several parts ("Al Shati, Corniche"). `sameDistrict(a, b)` says whether two such
 * strings name one district; `canonicalDistrict(s)` is the key it compares.
 *
 * A string is folded first (`fold`): Unicode marks gone (accents, Arabic short vowels and hamza seats), Arabic
 * letter forms unified as lib/inventory.mjs `normalise` does (أ إ آ → ا, ة → ه, ى/ئ → ي, ؤ → و), apostrophes
 * dropped, the words "district", «حي», "suburb", «ضاحية» and part numbers dropped, every Latin article (al, el,
 * ash, …) and the Arabic «ال» on each word dropped, and a few Latin spellings evened out (ee → i, oo/ou → u, a
 * doubled letter once, a final -ah → -a). The folded key is then looked up in the alias table, so the spellings
 * folding cannot join ("Obhur" / «أبحر», "Durrat" / «درة العروس») still meet. A key the table does not know is
 * its own district: two spellings that fold alike match, nothing else does.
 *
 * The table is DATA, copied (never imported) from TK's src/properties.js NEIGHBORHOOD_ALIASES (Jeddah and Riyadh,
 * read on 2026-12-11), plus every district a Bona listing names (src/data/listings.json, same day) and its
 * spellings, and a few spellings added to TK's entries («الكورنيش», «كورنيش»). Two TK entries are corrected on the way: one alias named two districts ('arid', and 'arrid', which
 * folds to it, for both العارض and عريض: kept for العارض only), and TK spells درة البساتين «درة الباسطين» (its
 * spelling is kept as an alias of the listing's). No folded key names two districts (reach-districts.test.mjs).
 *
 * Pure: no I/O, no state.
 */
import { normalise } from '../inventory.mjs';

/** canonical (Arabic) → its spellings. Order does not matter; the canonical name is an alias of itself. */
export const DISTRICT_ALIASES = Object.freeze({
  // ---- TK src/properties.js NEIGHBORHOOD_ALIASES (Jeddah) ----
  'الشاطئ': ['al-shati', 'al shati', 'shati', 'الشاطي', 'الشاطئ 1', 'الشاطئ 2', 'الشاطئ 6', 'al shati 1', 'al shati 2', 'al shati 6', "al-shate'a", "al shate'a", 'al shatea', 'shatea', "ash-shati'", 'ash shati'],
  'المرجان': ['al-murjan', 'al murjan', 'murjan', 'al-morjan', 'al morjan', 'morjan'],
  'الروضة': ['al-rawdah', 'al rawdah', 'rawdah', 'الروضه'],
  'الأندلس': ['al-andalus', 'al andalus', 'andalus', 'الاندلس'],
  'الخالدية': ['al-khalidiyah', 'al khalidiyah', 'khalidiyah', 'الخالديه', 'al khalidiyah district', 'alkhalidiyah'],
  'أبحر': ['obhur', 'north obhur', 'abhar al shamaliya', 'abhur al shamaliya', 'north abhar', 'أبحر الشمالية', 'ابحر', 'ابحر الشمالية'],
  'الحمراء': ['al hamra', 'al hamra district', 'hamra'],
  'الريان': ['al-rayyan', 'al rayyan', 'rayyan', 'الريان'],
  'النزهة': ['al-nuzhah', 'al nuzhah', 'nuzhah', 'al nuzha', 'النزهه'],
  'كورنيش جدة': ['jeddah corniche', 'corniche', 'al corniche', 'الكورنيش', 'كورنيش'],
  'طريق الملك عبدالعزيز': ['king abdulaziz road', 'king abdul aziz road'],
  'النهضة': ['al-nahda', 'al nahda', 'al nahdah', 'nahdah', 'النهضه'],
  'السلامة': ['al-salamah', 'al salamah', 'salamah', 'السلامه'],
  'الفيحاء': ['al-fayha', 'al fayha', 'fayha', 'al-fayhaa', 'al fayhaa', 'fayhaa', 'الفيحا'],
  'الزهراء': ['al-zahra', 'al zahra', 'zahra', 'الزهرا'],
  'المحمدية': ['al-mohamadyah', 'al mohamadyah', 'al mohamediya', 'al mohamadia', 'mohamadyah', 'al mohammadiyah', 'al-mohammadiyah', 'mohammadiyah'],
  'درة العروس': ['durrat al arous', 'durrat alarous', 'durrat al-arous', 'durratalarous', 'durrat', 'durra', 'الدرة', 'درة', 'درة العروس'],
  'البندر': ['al-bandar', 'al bandar', 'bandar'],
  'اللؤلؤ': ['al-lulu', 'al lulu', 'lulu', 'اللولو'],
  // ---- TK src/properties.js NEIGHBORHOOD_ALIASES (Riyadh) ----
  'النرجس': ['al-narjis', 'al narjis', 'narjis', 'narjes', 'حي النرجس'],
  'العارض': ['al-arid', 'al arid', 'arid', 'al-aarid', 'aarid', 'العارد'],
  'عريض': ['urayd', 'al-urayd', 'عريض الرياض'],
  'العقيق': ['al-aqiq', 'al aqiq', 'aqiq'],
  'الحزم': ['al-hazm', 'al hazm', 'hazm'],
  'الرمال': ['al-rimal', 'al rimal', 'rimal'],
  'المهدية': ['al-mahdiyah', 'al mahdiyah', 'mahdiyah', 'mahdiya', 'المهدية✨'],
  'الخير': ['al-khair', 'al khair', 'khair', 'al-khayr', 'حي الخير', 'الخير-'],
  'بدر': ['badr', 'al-badr', 'al badr'],
  'العوالي': ['al-awali', 'al awali', 'awali'],
  'الربيع': ['al-rabei', 'al rabei', 'rabei', 'al-rabee', 'rabee'],
  'النسيم': ['al-nasim', 'al nasim', 'nasim', 'naseem'],
  'العليا': ['al-olaya', 'al olaya', 'olaya', 'al-ulaya'],
  'الملقا': ['al-malqa', 'al malqa', 'malqa'],
  'الياسمين': ['al-yasmin', 'al yasmin', 'yasmin', 'yasmeen'],
  'الدرعية': ['al-diriyah', 'al diriyah', 'diriyah', 'diraiyah'],
  'حطين': ['hittin', 'hatten'],
  'الصحافة': ['al-sahafa', 'al sahafa', 'sahafa', 'sahafah'],
  'النخيل': ['al-nakhil', 'al nakhil', 'nakhil', 'nakheel'],
  'الفلاح': ['al-falah', 'al falah', 'falah'],
  'البيان': ['al-bayan', 'al bayan', 'bayan'],
  'نمار': ['namar', 'al-namar', 'namar district'],
  'مرات': ['murat', 'mraat'],
  'السلام': ['al-salam', 'al salam', 'salam', 'al-salaam'],
  'المنصورة': ['al-mansurah', 'al mansurah', 'mansurah', 'mansoura', 'المنصوره'],
  'السليمانية': ['al-sulaimaniyah', 'sulaimaniyah', 'sulaymaniyah'],
  'القيروان': ['al-qairawan', 'qairawan', 'al qairawan'],
  'الواحة': ['al-waha', 'al waha', 'waha'],
  'حي السفارات': ['diplomatic quarter', 'dq', 'al safarat', 'حي السفارات'],
  'الرحمانية': ['al-rahmaniyah', 'rahmaniyah'],
  'العزيزية': ['al-aziziyah', 'aziziyah'],
  // ---- Bona listings (src/data/listings.json location.district, 2026-12-11) not in TK's table ----
  'درة البساتين': ['durrat al basateen', 'durrat al-basateen', 'durrat albasateen', 'durrat basateen', 'durrat al basatin', 'درة الباسطين'],
  'البساتين': ['al basateen', 'al-basateen', 'basateen', 'al basatin'],
  'الوريف': ['al-wareef', 'al wareef', 'wareef', 'al warif'],
  'الغروب': ['al ghoroub', 'al-ghoroub', 'ghoroub', 'al ghurub', 'al ghuroob', 'al ghoroub suburb'],
  'الرحاب': ['al rehab', 'al-rehab', 'rehab', 'al rihab'],
  'جدة هايتس': ['jeddah heights'],
  'الياقوت': ['al yaqoot', 'al-yaqoot', 'yaqoot', 'al yaqout'],
  'خيالا': ['khayala', 'khayala suburb'],
  'سدرة': ['sedra', 'sidra'],
  'لبن': ['laban', 'laban district'],
  'ميدان': ['meydan', 'meydan district'],
  'آيدا': ['aida'],
  'بيناهابيس': ['benahavis', 'benahavís'],
  'كوستا ديل سول': ['costa del sol'],
  'هامبستيد': ['hampstead'],
});

/** Cities, by a lower-case English id. TK's CITY_ALIASES (copied, 2026-12-11) plus the cities of Bona's listings. */
const CITY_ALIASES = Object.freeze({
  jeddah: ['Jeddah', 'جدة', 'جده', 'jiddah', 'jedda'],
  riyadh: ['Riyadh', 'الرياض', 'riyad'],
  mecca: ['Mecca', 'مكة', 'مكة المكرمة', 'makkah', 'makka'],
  medina: ['Medina', 'المدينة', 'المدينة المنورة', 'madinah', 'al madinah', 'al madinah al munawwarah', 'madinah munawwarah'],
  dammam: ['Dammam', 'الدمام'],
  khobar: ['Khobar', 'الخبر', 'al khobar', 'al-khobar'],
  dubai: ['Dubai', 'دبي'],
  muscat: ['Muscat', 'مسقط'],
  marbella: ['Marbella', 'ماربيا', 'ماربيلا'],
  london: ['London', 'لندن'],
});

/** Countries, by ISO code: a need that names one of these abroad names its listings (sameCity). */
const COUNTRY_ALIASES = Object.freeze({
  sa: ['Saudi Arabia', 'KSA', 'Saudi', 'السعودية', 'المملكة العربية السعودية', 'المملكة'],
  om: ['Oman', 'عمان', 'سلطنة عمان'],
  ae: ['United Arab Emirates', 'UAE', 'Emirates', 'الإمارات', 'الامارات', 'الإمارات العربية المتحدة'],
  es: ['Spain', 'إسبانيا', 'اسبانيا'],
  gb: ['United Kingdom', 'UK', 'England', 'Britain', 'المملكة المتحدة', 'بريطانيا', 'انجلترا', 'إنجلترا'],
});

/** Words that say "a district" and nothing about which one (after normalise). */
const NOISE_WORDS = new Set(['district', 'neighborhood', 'neighbourhood', 'quarter', 'area', 'suburb', 'حي', 'منطقه', 'ضاحيه']);
/** Latin articles a transliteration puts before a word ("Al Shati", "El Shati", "Ash-Shati", "Ad-Diriyah"). */
const ARTICLES = new Set(['al', 'el', 'ash', 'as', 'ad', 'ar', 'at', 'az', 'an', 'the']);
const ARABIC_RE = /[؀-ۿ]/;

/** One Latin word with its common transliteration variants evened out. */
function foldLatin(w) {
  return w.replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/ou/g, 'u').replace(/([a-z])\1+/g, '$1').replace(/([aeiou])h$/, '$1');
}

/** One word: the Arabic article off (when a word is left), Latin variants evened out. */
function foldWord(w) {
  if (ARABIC_RE.test(w)) return w.startsWith('ال') && w.length > 3 ? w.slice(2) : w;
  return foldLatin(w);
}

/**
 * The folded form of a place name, or null when nothing of a name is left (an empty string, "District", «حي»,
 * "Al", a part number alone, anything that is not a string).
 */
export function fold(s) {
  if (typeof s !== 'string') return null;
  const words = normalise(s.normalize('NFD').replace(/\p{M}/gu, '').replace(/['’ʼ‘`]/g, ''))
    .split(' ')
    .filter((w) => w && !NOISE_WORDS.has(w) && !ARTICLES.has(w) && !/^\d+$/.test(w) && w !== 'ال')
    .map(foldWord)
    .filter(Boolean);
  return words.length ? words.join(' ') : null;
}

/**
 * folded spelling → its entry's key, built once from a table: a district's folded canonical name (`keyOf` fold),
 * a city's or a country's own id (`keyOf` the id itself, which is never folded: 'jeddah' stays 'jeddah').
 */
function indexOf(table, keyOf) {
  const out = new Map();
  for (const [canonical, aliases] of Object.entries(table)) {
    const key = keyOf(canonical);
    for (const a of [canonical, ...aliases]) {
      const k = fold(a);
      if (k && !out.has(k)) out.set(k, key);
    }
  }
  return out;
}
const DISTRICTS = indexOf(DISTRICT_ALIASES, fold);
const CITIES = indexOf(CITY_ALIASES, (id) => id);
const COUNTRIES = indexOf(COUNTRY_ALIASES, (id) => id);

/** The district key a string names (its alias's canonical, else its own folded form), or null. */
export function canonicalDistrict(s) {
  const k = fold(s);
  return k ? (DISTRICTS.get(k) ?? k) : null;
}

/** A district string's parts: "Al Shati, Corniche" → ["Al Shati", "Corniche"] (Latin or Arabic commas, a slash). */
export function districtParts(s) {
  if (typeof s !== 'string') return [];
  return s.split(/[,،/|]/).map((p) => p.trim()).filter(Boolean);
}

/** The keys a district string names: the whole string's and each part's. */
function keysOf(s) {
  const out = new Set();
  const whole = canonicalDistrict(s);
  if (whole) out.add(whole);
  for (const p of districtParts(s)) {
    const k = canonicalDistrict(p);
    if (k) out.add(k);
  }
  return out;
}

/** True when `a` and `b` name one district (any part of either; see the header). Never throws. */
export function sameDistrict(a, b) {
  const ka = keysOf(a);
  if (!ka.size) return false;
  for (const k of keysOf(b)) if (ka.has(k)) return true;
  return false;
}

/** A city's id ('jeddah', 'riyadh', 'medina', 'muscat', …), its own folded form when unknown, or null. */
export function canonicalCity(s) {
  const k = fold(s);
  return k ? (CITIES.get(k) ?? k) : null;
}

/** A country's ISO id ('sa', 'om', 'ae', 'es', 'gb'), or null. */
export function canonicalCountry(s) {
  const k = fold(s);
  return k ? (COUNTRIES.get(k) ?? null) : null;
}

/**
 * Whether a need's city names a listing's place: the listing's city (en or ar), or its country when that is not
 * Saudi Arabia (a need "in Oman" names the Muscat listings; "Saudi Arabia" names no city: a Saudi need names its
 * city, Jeddah by default, lib/reach/match.mjs).
 * @param {string} needCity
 * @param {{ city?: {en?: string, ar?: string}, country?: {en?: string, ar?: string} }} location  a listing's `location`
 */
export function sameCity(needCity, location) {
  const city = canonicalCity(needCity);
  if (!city) return false;
  for (const name of [location?.city?.en, location?.city?.ar]) if (canonicalCity(name) === city) return true;
  const country = canonicalCountry(needCity);
  if (!country || country === 'sa') return false;
  return [location?.country?.en, location?.country?.ar].some((name) => canonicalCountry(name) === country);
}
