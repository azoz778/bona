/* District pages (/districts/ and /districts/<slug>/, src/data/districts.json).

   Search Console, 24 Dec 2026: buyers search by district ("villas for sale in al shati jeddah", "فلل للبيع في حي الخالدية
   جدة", "lands in north jeddah") and Bona had no page for one. What may stand on such a page:
   - homes and plots that are for sale and available today, taken from listings.json at build time (the daily deploy syncs
     prices and status first, so a sold plot leaves its district page the same day);
   - never an off-plan project: no Bona listing has a Wafi number (docs/checklists/rega-ad-licences.md, section 5);
   - our own words without a price, and only figures the listing itself has (provenBy): a note whose listing changed is
     dropped by the build, not printed wrong.
   No JSON import here: the callers pass the data in, so node can test this file as it is. */
import { formatNumber, formatPrice, type Locale } from './i18n.ts';
import type { Kind, Listing, Localised } from './listings';

export interface District {
  slug: string;
  name: Localised;
  /** The name as it stands after "in": "Al Shati" / "حي الشاطئ". */
  place: Localised;
  /** Arabic district names of the listings that belong here (compared by districtKey). */
  match: string[];
  /** Listings filed under another district that belong here too. */
  ids?: string[];
  /** One or two sentences about the district, from what our listings and their brochures say. */
  intro: Localised;
  /** A fact about every property on the page; shown only while all of them are in `from`. */
  shared?: { from: string[]; text: Localised };
  /** What sets each listing apart, by listing id. */
  notes: Record<string, Localised>;
}

/** districts.json as the type above (its records differ too much for TypeScript to see it by itself). */
export const asDistricts = (data: unknown): District[] => data as District[];

/** One key for "حي الشاطئ", "الشاطئ 1" and "الشاطئ، الكورنيش". */
export function districtKey(ar?: string | null): string {
  return (ar ?? '').split('،')[0].replace(/[0-9\u0660-\u0669]+/g, ' ').replace(/^\s*حي\s+/, ' ')
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
}

const KIND_ORDER: Kind[] = ['house', 'apartment', 'land', 'building'];
const kindRank = (l: Listing) => KIND_ORDER.indexOf(l.kind as Kind);
const priced = (l: Listing) => l.price?.amount != null && !l.price.onRequest;
const priceRank = (l: Listing) => (priced(l) ? l.price.amount! : Number.MAX_SAFE_INTEGER);

/** For sale and available now, in Jeddah. */
const onSale = (l: Listing) => l.status === 'available' && l.category === 'buy' && l.location?.city?.en === 'Jeddah';

/** What stands on a district's page: houses, apartments, land; the lowest price first. */
export function districtListings(d: District, listings: Listing[]): Listing[] {
  const keys = new Set(d.match.map(districtKey));
  return listings
    .filter((l) => onSale(l) && (keys.has(districtKey(l.location.district?.ar)) || (d.ids ?? []).includes(l.id)))
    .sort((a, b) => kindRank(a) - kindRank(b) || priceRank(a) - priceRank(b));
}

/** The districts that have something for sale, with it. */
export function districtsOf(districts: District[], listings: Listing[]): { district: District; items: Listing[] }[] {
  return districts.map((district) => ({ district, items: districtListings(district, listings) })).filter((x) => x.items.length > 0);
}

/** The pages with nothing on them today, in both languages: a district without a home or plot for sale, and the rentals
    page without a rental. Such a page is noindex (DistrictPage, PropertiesPage) and out of the sitemap (astro.config.mjs)
    until the next build after a home arrives. */
export function emptyPagePaths(districts: District[], listings: Listing[]): string[] {
  const empty = districts.filter((d) => !districtListings(d, listings).length).map((d) => `/districts/${d.slug}/`);
  if (!listings.some((l) => l.category === 'rent')) empty.push('/properties/for-rent/');
  return empty.flatMap((path) => [path, `/ar${path}`]);
}

type Words = { one: Localised; many: Localised };
const WORDS: Record<Kind | 'villa', Words> = {
  villa: { one: { en: 'villa', ar: 'الفيلا' }, many: { en: 'villas', ar: 'فلل' } },
  house: { one: { en: 'house', ar: 'المنزل' }, many: { en: 'houses', ar: 'منازل' } },
  apartment: { one: { en: 'apartment', ar: 'الشقة' }, many: { en: 'apartments', ar: 'شقق' } },
  land: { one: { en: 'plot', ar: 'القطعة' }, many: { en: 'land', ar: 'أراضٍ' } },
  building: { one: { en: 'building', ar: 'العمارة' }, many: { en: 'buildings', ar: 'عمارات' } },
};
/** The plural with "the", for the price lines. */
const THE_MANY: Record<Kind | 'villa', Localised> = {
  villa: { en: 'villas', ar: 'الفلل' }, house: { en: 'houses', ar: 'المنازل' }, apartment: { en: 'apartments', ar: 'الشقق' },
  land: { en: 'plots', ar: 'القطع' }, building: { en: 'buildings', ar: 'العمارات' },
};
/** Buyers search for "villas": the word stands when every house on the page is one. */
const wordKey = (kind: Kind, items: Listing[]): Kind | 'villa' => (kind === 'house' && items.every((l) => l.type === 'villa') ? 'villa' : kind);
const groups = (items: Listing[]) => KIND_ORDER.map((kind) => ({ kind, items: items.filter((l) => l.kind === kind) })).filter((g) => g.items.length > 0);

/** "a", "a and b", "a, b and c". */
const englishList = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] ?? '');

/** "Villas and land" / "فلل وأراضٍ"; "Property" / "عقارات" on an empty page. */
export function kindsText(items: Listing[], locale: Locale): string {
  const words = groups(items).map((g) => WORDS[wordKey(g.kind, g.items)].many[locale]);
  if (locale === 'ar') return words.join(' و') || 'عقارات';
  const text = englishList(words) || 'property';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Title and H1: "Villas and land for sale in Al Khalidiyah, Jeddah". */
export function districtTitle(d: District, items: Listing[], locale: Locale): string {
  return locale === 'ar'
    ? `${kindsText(items, 'ar')} للبيع في ${d.place.ar}، جدة`
    : `${kindsText(items, 'en')} for sale in ${d.place.en}, Jeddah`;
}

/** Search description, 100 to 155 characters for every district and every stock (scripts/test/districts.test.mjs). */
export function districtMeta(d: District, items: Listing[], locale: Locale): string {
  const title = districtTitle(d, items, locale);
  if (!items.length) {
    return locale === 'ar'
      ? `${title}. لا يوجد لدى بونا منزل أو أرض للبيع هنا حالياً: اكتب لنا عبر واتساب المساحة والميزانية اللتين تريدهما.`
      : `${title}. Bona has no home or plot for sale here today: tell us on WhatsApp the size and budget you have in mind.`;
  }
  return locale === 'ar'
    ? `${title}: المساحة والسعر المطلوب لكل عقار جنباً إلى جنب، وما يميّزه. اسأل بونا عبر واتساب واحجز معاينة.`
    : `${title}. Compare sizes and asking prices side by side, then ask Bona on WhatsApp.`;
}

/** Search description of /districts/, naming the districts it gets (the page gives those with something for sale): 100 to
    155 characters for every stock, or test:dist stops the deploy of the day a home sells. */
export function districtsMeta(districts: District[], locale: Locale): string {
  const names = districts.map((d) => d.name[locale]);
  if (!names.length) {
    return locale === 'ar'
      ? 'عقارات للبيع في جدة حسب الحي. لا يوجد لدى بونا منزل أو أرض للبيع في هذه الأحياء حالياً: اكتب لنا عبر واتساب المساحة والميزانية اللتين تريدهما.'
      : 'Homes and land for sale in Jeddah by district. Bona has none for sale in these districts today: tell us on WhatsApp the size and budget you have in mind.';
  }
  if (locale === 'ar') return `عقارات للبيع في جدة حسب الحي: ${names.join(' و')}. قارن المساحات والأسعار المطلوبة لكل عقار، واسأل بونا عبر واتساب.`;
  const text = `Homes and land for sale in Jeddah by district: ${englishList(names)}. Compare sizes and asking prices`;
  const ask = `${text}, then ask Bona on WhatsApp.`;
  return ask.length <= 155 ? ask : `${text}.`;
}

const sizeOf = (l: Listing): number | null => (l.kind === 'land' ? l.specs?.plotSqm : l.specs?.areaSqm) ?? null;

/** Asking price divided by size, rounded: plots and apartments with one fixed SAR price. A villa's price covers a plot and
    a building, and a "from" price belongs to no one size, so those have none. */
export function perSqm(l: Listing): number | null {
  const size = sizeOf(l);
  if ((l.kind !== 'land' && l.kind !== 'apartment') || !size || !priced(l) || l.price.from || l.price.currency !== 'SAR') return null;
  return Math.round(l.price.amount! / size);
}

/** What the sellers ask for the properties on the page, one sentence a kind. A kind with a missing price or size gets none. */
export function priceLines(items: Listing[], locale: Locale): string[] {
  const cash = (amount: number) => formatPrice({ amount, currency: 'SAR' }, locale);
  const range = (list: number[]) => [Math.min(...list), Math.max(...list)] as const;
  return groups(items).flatMap(({ kind, items: list }) => {
    const sizes = list.map(sizeOf);
    if (sizes.some((n) => !n) || list.some((l) => !priced(l) || l.price.currency !== 'SAR')) return [];
    const land = kind === 'land';
    const house = kind === 'house';
    const prices = land ? list.map(perSqm) : list.map((l) => l.price.amount);
    if (prices.some((n) => n == null)) return [];
    const [lo, hi] = range(prices as number[]);
    const [small, large] = range(sizes as number[]);
    const key = wordKey(kind, list);
    const one = list.length === 1;
    const from = list.some((l) => l.price.from);
    if (locale === 'ar') {
      const who = `لل${(one ? WORDS[key].one.ar : THE_MANY[key].ar).slice(2)} هنا`; // ل + ال = لل
      const unit = land ? ' للمتر المربع' : '';
      const size = small === large
        ? `بمساحة ${house ? 'بناء ' : ''}${formatNumber(small)} م²`
        : `بمساحات ${house ? 'بناء ' : ''}من ${formatNumber(small)} إلى ${formatNumber(large)} م²`;
      if (from) return [`${one ? 'يبدأ السعر المطلوب' : 'تبدأ الأسعار المطلوبة'} ${who} من ${cash(lo)}${unit}، ${size}.`];
      if (lo === hi) return [`السعر المطلوب ${who} ${cash(lo)}${unit}، ${size}.`];
      return [`الأسعار المطلوبة ${who} من ${formatNumber(lo)} إلى ${cash(hi)}${unit}، ${size}.`];
    }
    const who = `the ${one ? WORDS[key].one.en : THE_MANY[key].en} here`;
    const unit = land ? ' per sqm' : '';
    const size = `for ${small === large ? '' : house ? '' : 'sizes from '}${small === large ? '' : `${formatNumber(small)} to `}${formatNumber(large)} sqm${house ? ' built' : ''}`;
    if (from) return [`${one ? 'The asking price of' : 'Asking prices for'} ${who} ${one ? 'starts' : 'start'} at ${cash(lo)}${unit}, ${size}.`];
    if (lo === hi) return [`The asking price of ${who} is ${cash(lo)}${unit}, ${size}.`];
    return [`Asking prices for ${who} run from ${cash(lo)} to ${cash(hi)}${unit}, ${size}.`];
  });
}

/** The share picture: of a property on the page, not a stand-in from another building (a developer's unit or a photoNote
    listing shows those). Undefined = the brand picture. */
export function districtCover(items: Listing[]): string | undefined {
  return items.find((l) => !l.photoNote && !l.unit && l.images?.[0])?.images[0].src;
}

/** Every number in a text, digits and separators made one form. */
const figures = (text: string): string[] => (text
  .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x660)).replace(/\u066C/g, ',').replace(/\u066B/g, '.')
  .match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => String(Number(n.replace(/,/g, ''))));

const COUNTS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
/** The bedrooms an English text names: "Four master bedrooms" is 4. */
const bedroomsIn = (text: string) => [...text.matchAll(/\b(\w+)[- ](?:master )?bedrooms?\b/gi)].map((m) => COUNTS.indexOf(m[1].toLowerCase()) + 1).filter((n) => n > 0);

/** True when each figure in `text` stands in the listings' own title, words, highlights or specs, and a number of bedrooms
    is theirs. */
export function provenBy(text: string, listings: Listing[]): boolean {
  if (!listings.length) return false;
  const has = new Set(listings.flatMap((l) => [
    ...Object.values(l.specs ?? {}).filter((v) => typeof v === 'number').map(String),
    ...figures([l.title?.en, l.title?.ar, l.description?.en, l.description?.ar, ...(l.highlights?.en ?? []), ...(l.highlights?.ar ?? [])].filter(Boolean).join(' \n ')),
  ]));
  return figures(text).every((n) => has.has(n)) && bedroomsIn(text).every((n) => listings.some((l) => l.specs?.beds === n));
}

/** Our note on a listing, while the listing still proves both languages of it. */
export function noteFor(d: District, l: Listing, locale: Locale): string | null {
  const note = d.notes[l.id];
  return note && provenBy(note.en, [l]) && provenBy(note.ar, [l]) ? note[locale] : null;
}

/** The fact that holds for the whole page: gone as soon as one property on it is not in `from`, or does not prove it. */
export function sharedFact(d: District, items: Listing[], locale: Locale): string | null {
  const { from = [], text } = d.shared ?? {};
  const holds = items.length > 0 && items.every((l) => from.includes(l.id) && provenBy(`${text?.en} ${text?.ar}`, [l]));
  return text && holds ? text[locale] : null;
}
