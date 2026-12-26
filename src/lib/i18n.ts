export type Locale = 'en' | 'ar';
export const locales: Locale[] = ['en', 'ar'];
export const defaultLocale: Locale = 'en';

export function dir(locale: Locale): 'ltr' | 'rtl' { return locale === 'ar' ? 'rtl' : 'ltr'; }

/** Localised path: en => '/x/', ar => '/ar/x/'. Always trailing slash. */
export function localePath(locale: Locale, path = '/'): string {
  let p = path.startsWith('/') ? path : `/${path}`;
  if (!p.endsWith('/')) p += '/';
  return locale === 'en' ? p : `/ar${p}`;
}

/** Given a current pathname, return the equivalent path in the other locale. */
export function switchLocalePath(current: string, to: Locale): string {
  const stripped = current.replace(/^\/ar(?=\/|$)/, '') || '/';
  return localePath(to, stripped);
}

export function localeFromPath(pathname: string): Locale {
  return /^\/ar(\/|$)/.test(pathname) ? 'ar' : 'en';
}

/** Pick a localised string from {en, ar} objects, falling back to en. */
export function t<T = string>(obj: { en: T; ar?: T } | undefined | null, locale: Locale): T {
  if (!obj) return '' as unknown as T;
  return (obj[locale] ?? obj.en) as T;
}

const currencyLabel: Record<string, { en: string; ar: string }> = {
  SAR: { en: 'SAR', ar: 'ر.س' }, AED: { en: 'AED', ar: 'د.إ' }, EUR: { en: '€', ar: '€' }, USD: { en: '$', ar: '$' }, OMR: { en: 'OMR', ar: 'ر.ع' },
};

export function formatPrice(price: { amount: number | null; currency: string; from?: boolean; period?: string | null; onRequest?: boolean }, locale: Locale): string {
  if (!price || price.onRequest || price.amount == null) return locale === 'ar' ? 'السعر عند الطلب' : 'Price on request';
  const n = new Intl.NumberFormat('en-US').format(price.amount); // Western digits in both locales (Saudi convention for prices)
  const cur = currencyLabel[price.currency]?.[locale] ?? price.currency;
  const core = locale === 'ar' ? `${n} ${cur}` : (cur.length === 1 ? `${cur}${n}` : `${cur} ${n}`);
  const from = price.from ? (locale === 'ar' ? 'ابتداءً من ' : 'From ') : '';
  const period = price.period ? (locale === 'ar' ? (price.period === 'year' ? ' / سنوياً' : ' / شهرياً') : (price.period === 'year' ? ' / year' : ' / month')) : '';
  return `${from}${core}${period}`;
}

/**
 * The second line under a price when the brochure also prints one for housing-subsidy (Sakani)
 * beneficiaries ("السعر لمستفيدي الدعم"). Empty string when the listing has none, so callers can
 * render it conditionally. `amount` is the regular price; this is the lower, subsidised one.
 */
export function formatSubsidisedPrice(price: { amount: number | null; currency: string; from?: boolean; onRequest?: boolean; subsidisedAmount?: number | null }, locale: Locale): string {
  const s = price?.subsidisedAmount;
  if (!price || price.onRequest || price.amount == null || typeof s !== 'number' || !(s > 0)) return '';
  const value = formatPrice({ amount: s, currency: price.currency, from: price.from }, locale);
  return locale === 'ar' ? `لمستفيدي الدعم (سكني): ${value}` : `Sakani beneficiaries: ${value}`;
}

/** Western-digit number (e.g. 1,250) in both locales. */
export function formatNumber(n: number): string { return new Intl.NumberFormat('en-US').format(n); }

/** WhatsApp deep link with a pre-filled message. */
export function waLink(wa: string, message: string): string {
  return `https://wa.me/${wa}?text=${encodeURIComponent(message)}`;
}

/** Other locale (for the language switch). */
export function otherLocale(locale: Locale): Locale { return locale === 'en' ? 'ar' : 'en'; }

/* ------------------------------------------------------------------ */
/* UI strings. Use with t(ui.key, locale).                              */
/* ------------------------------------------------------------------ */
type L = { en: string; ar: string };
const s = (en: string, ar: string): L => ({ en, ar });

export const ui = {
  // Navigation / chrome
  skipToContent: s('Skip to content', 'انتقل إلى المحتوى'),
  navProperties: s('Properties', 'العقارات'),
  navOffPlan: s('Off-Plan', 'على الخارطة'),
  navInternational: s('International', 'عقارات دولية'),
  navAbout: s('About us', 'من نحن'),
  navHouses: s('Houses', 'منازل'),
  navApartments: s('Apartments', 'شقق'),
  navLand: s('Land', 'أراضٍ'),
  navBuildings: s('Buildings', 'عمارات'),
  navAllProperties: s('All properties', 'جميع العقارات'),
  navTours: s('Virtual tours', 'جولات افتراضية'),
  navPrivacy: s('Privacy policy', 'سياسة الخصوصية'),
  navSell: s('Sell', 'بِع معنا'),
  navContact: s('Contact', 'تواصل'),
  languageSwitch: s('العربية', 'English'),
  languageSwitchAria: s('Switch to Arabic', 'التبديل إلى الإنجليزية'),
  openMenu: s('Open menu', 'فتح القائمة'),
  closeMenu: s('Close menu', 'إغلاق القائمة'),
  menuLandmark: s('Mobile menu', 'قائمة الجوال'),
  whatsapp: s('WhatsApp', 'واتساب'),
  chatOnWhatsApp: s('Chat on WhatsApp', 'تواصل عبر واتساب'),
  callUs: s('Call', 'اتصل'),
  instagram: s('Instagram', 'إنستغرام'),
  home: s('Home', 'الرئيسية'),
  privateRealEstate: s('Private real estate, Jeddah', 'عقارات خاصة، جدة'),
  allRightsReserved: s('All rights reserved.', 'جميع الحقوق محفوظة.'),
  footerCreditBy: s('Website by', 'الموقع من تنفيذ'), // + the A2Z IT Solutions link (Footer.astro)
  regaLicence: s('REGA FAL', 'رخصة فال'),
  // The FAL licence is the broker's own (site.json → advertiser), not Bona's: Bona has no CR yet.
  footerBroker: s('Bona works through its licensed broker, {name}', 'تعمل بونا عبر وسيطها المرخّص {name}'),
  crNumber: s('CR', 'س.ت'),
  footerNav: s('Navigate', 'التنقل'),
  footerContact: s('Contact', 'التواصل'),
  // Service area, not an office address (owner, 22 Dec 2026): footer column and contact page.
  serviceArea: s('Service area', 'نطاق الخدمة'),
  byAppointment: s('Viewings and meetings by appointment', 'المعاينات واللقاءات بموعد مسبق'),

  // Home
  // Search title after the brand (HomePage.astro): "Bona Real Estate — …" / "بونا — …". {city} = site.json address.
  homePageTitle: s('Luxury villas and apartments in {city}', 'فلل وشقق فاخرة للبيع في {city}'),
  heroSubline: s(
    'A private boutique representing a small, curated portfolio of villas, penthouses and waterfront residences in Jeddah and beyond.',
    'بوتيك خاص يمثّل محفظة صغيرة منتقاة من الفلل والبنتهاوس ومساكن الواجهة البحرية في جدة وخارجها.'
  ),
  exploreProperties: s('Explore properties', 'استعرض العقارات'),
  privateEnquiry: s('Private enquiry', 'استفسار خاص'),
  selectedResidences: s('Selected residences', 'مساكن مختارة'),
  selectedResidencesIntro: s('A few of the homes we are representing at the moment.', 'بعض المنازل التي نمثّلها حالياً.'),
  viewAllProperties: s('View all properties', 'جميع العقارات'),
  markets: s('Markets', 'الأسواق'),
  marketsIntro: s('Jeddah first. Then the places our clients keep returning to.', 'جدة أولاً، ثم الوجهات التي يعود إليها عملاؤنا.'),
  theHouse: s('The house', 'الدار'),
  homeAboutStatement: s(
    'Bona is a private boutique, not a portal. We take on a handful of homes at a time and handle each one at principal level, from pricing and presentation to the quiet introductions that close.',
    'بونا بوتيك خاص، لا منصة إعلانات. نتولّى عدداً محدوداً من المنازل في كل مرة، ونعالج كلّاً منها على مستوى الشركاء: من التسعير والعرض إلى التعريفات الهادئة التي تُتمّ الصفقة.'
  ),
  aboutBona: s('About us', 'من نحن'),
  sellWithBona: s('Sell with Bona', 'بِع مع بونا'),
  sellBandText: s(
    'Discreet marketing, qualified buyers and one point of contact from the first conversation to the handover.',
    'تسويق بتحفّظ، ومشترون جادّون، وجهة تواصل واحدة من أول محادثة حتى التسليم.'
  ),
  listYourProperty: s('List your property', 'اعرض عقارك'),
  followOnInstagram: s('Follow the house on Instagram', 'تابع الدار على إنستغرام'),
  instagramBandText: s('New residences, walkthroughs and a little of Jeddah, most days.', 'مساكن جديدة وجولات ولمحات من جدة، في أغلب الأيام.'),
  speakWithUs: s('Speak with us', 'تحدّث معنا'),
  contactBandText: s('WhatsApp is the fastest way to reach us. Bona’s AI assistant answers at any hour, and a principal follows up personally.', 'واتساب أسرع طريقة للوصول إلينا. تردّ مساعدة بونا الذكية، التي تعمل بالذكاء الاصطناعي، في أي وقت، ويتابع معك أحد شركاء الدار بنفسه.'),

  // Properties
  properties: s('Properties', 'العقارات'),
  propertiesIntro: s('Every residence Bona currently represents, in Jeddah, Riyadh and a few places further afield.', 'كل المساكن التي تمثّلها بونا حالياً، في جدة والرياض ووجهات أبعد قليلاً.'),
  // Index pages: `…Title` is the search title (<title> and og:title, the brand is added after it); `…Heading` is the
  // short H1 label, which also names the page in its breadcrumb and CollectionPage. Search Console, 22 Dec 2026: the
  // one-word titles ("Apartments — Bona") had no search words. Off-plan and land keep one key for both (their title
  // already carries the search words; test/seo-jsonld.test.mjs pins title and H1 together), and so do buildings.
  propertiesPageTitle: s('Properties for sale in Jeddah and beyond', 'عقارات للبيع في جدة وخارجها'),
  propertiesMetaDesc: s('Villas, penthouses, apartments and land represented by Bona in Jeddah and Riyadh, plus a small selection abroad. Enquire about any home on WhatsApp.', 'فلل وبنتهاوس وشقق وأراضٍ تمثّلها بونا في جدة والرياض، ومجموعة صغيرة خارج المملكة. استفسر عن أي عقار مباشرة عبر واتساب أو الهاتف.'),
  all: s('All', 'الكل'),
  allTypes: s('All types', 'كل الأنواع'),
  type: s('Type', 'النوع'),
  sortBy: s('Sort', 'الترتيب'),
  sortNewest: s('Newest', 'الأحدث'),
  sortPriceHigh: s('Price, high to low', 'السعر: من الأعلى'),
  sortPriceLow: s('Price, low to high', 'السعر: من الأدنى'),
  residencesCount: s('{n} residences', '{n} عقار'), // AR: use arCount(n, 'residence') instead
  residenceCountOne: s('1 residence', 'عقار واحد'),
  noMatches: s('No residences match these filters.', 'لا توجد عقارات تطابق هذه الخيارات.'),
  clearFilters: s('Clear filters', 'مسح الخيارات'),
  forSaleTitle: s('Villas, apartments and land for sale in Jeddah', 'فلل وشقق وأراضٍ للبيع في جدة'),
  forSaleHeading: s('Homes for sale', 'عقارات للبيع'),
  forSaleIntro: s('Villas, apartments and land for sale in Jeddah, represented by Bona.', 'فلل وشقق وأراضٍ للبيع في جدة، تمثّلها بونا.'),
  forSaleMetaDesc: s('Villas, apartments and land for sale in Jeddah, represented by Bona. Browse the homes and plots on offer and enquire about any of them on WhatsApp.', 'فلل وشقق وأراضٍ للبيع في جدة تمثّلها بونا. تصفّح العقارات المعروضة واستفسر عن أي منها مباشرة عبر واتساب أو الهاتف.'),
  forRentTitle: s('Homes for rent in Jeddah', 'عقارات للإيجار في جدة'),
  forRentHeading: s('Homes for rent', 'عقارات للإيجار'),
  forRentIntro: s('Furnished and unfurnished residences to rent, chosen with the same care as the homes we sell.', 'مساكن للإيجار، مفروشة وغير مفروشة، اخترناها بالعناية نفسها التي نختار بها ما نبيعه.'),
  forRentMetaDesc: s('Looking to rent a home in Jeddah? Tell Bona on WhatsApp what you need, the districts you prefer and when you plan to move in.', 'تبحث عن منزل للإيجار في جدة؟ أخبر بونا عبر واتساب بما تحتاجه والأحياء التي تفضّلها وموعد انتقالك المتوقع.'),
  // The rentals page while there is no rental: this sentence and the WhatsApp button in place of the filters and the count.
  forRentEmpty: s('There is no home for rent at the moment. Tell us on WhatsApp what you need, in which district and when you want to move in.', 'لا يوجد لدينا عقار للإيجار حالياً. اكتب لنا عبر واتساب ما تبحث عنه والحي الذي تفضّله وموعد انتقالك.'),
  forRentWaMessage: s('Hello Bona, I am looking for a home to rent in Jeddah.', 'السلام عليكم، أبحث عن منزل للإيجار في جدة.'),
  // EN names what the page's own intro is about — branded residences — which is also the query it
  // ranks ~22 for (Search Console, 2026-09-24). The Arabic title is untouched: its queries are project names.
  offPlanTitle: s('Off-plan and branded residences', 'مشاريع على الخارطة'),
  offPlanIntro: s('Branded residences and new developments from developers we know and trust.', 'مساكن بعلامات عالمية ومشاريع جديدة من مطوّرين نعرفهم ونثق بهم.'),
  offPlanMetaDesc: s('Off-plan apartments and villas in branded residences and new developments, from developers Bona knows and trusts. Compare projects and unit types with us.', 'شقق وفلل على الخارطة في مساكن بعلامات عالمية ومشاريع جديدة من مطوّرين نعرفهم ونثق بهم. قارن المشاريع وأنواع الوحدات، واسأل بونا عبر واتساب.'),
  internationalTitle: s('International homes for sale outside Saudi Arabia', 'عقارات دولية للبيع خارج المملكة'),
  internationalHeading: s('International', 'عقارات دولية'),
  internationalIntro: s('A small selection abroad: Dubai, the Côte d’Azur, the Costa del Sol and Oman, through partners we have worked with for years.', 'مجموعة صغيرة خارج المملكة: دبي والريفييرا الفرنسية وكوستا ديل سول وعُمان، عبر شركاء نعمل معهم منذ سنوات.'),
  internationalMetaDesc: s('A small selection of homes abroad, offered through partners Bona has worked with for years. Ask us on WhatsApp about buying a home outside Saudi Arabia.', 'مجموعة صغيرة من العقارات خارج المملكة نعرضها عبر شركاء نعمل معهم منذ سنوات. اسأل بونا عبر واتساب عن شراء منزل خارج السعودية.'),

  // District pages (DistrictPage.astro, DistrictsPage.astro; titles and price lines: src/lib/districts.ts)
  navDistricts: s('Districts', 'الأحياء'),
  districtsTitle: s('Property for sale in Jeddah, by district', 'عقارات للبيع في جدة حسب الحي'),
  districtsIntro: s('Each page lists the homes and plots Bona has for sale in that district, with sizes and asking prices side by side. Off-plan projects have their own page.', 'تعرض كل صفحة ما لدى بونا من منازل وقطع أراضٍ للبيع في ذلك الحي، مع المساحات والأسعار المطلوبة جنباً إلى جنب. ولمشاريع البيع على الخارطة صفحة خاصة بها.'),
  byDistrict: s('By district', 'حسب الحي'),
  districtCompare: s('Sizes and asking prices', 'المساحات والأسعار المطلوبة'),
  districtProperty: s('Property', 'العقار'),
  districtSize: s('Size', 'المساحة'),
  districtAsking: s('Asking price', 'السعر المطلوب'),
  districtPerSqm: s('Per sqm', 'سعر المتر'),
  districtPriceNote: s("Each price is the seller's asking price, not a valuation. Prices and availability can change, so ask us before you plan a visit.", 'كل سعر هو السعر الذي يطلبه البائع، وليس تقييماً. قد يتغير السعر والتوفر، فاسألنا قبل ترتيب الزيارة.'),
  districtListings: s('The properties', 'العقارات المعروضة'),
  districtEmpty: s('There is no home or plot for sale here at the moment.', 'لا يوجد منزل أو أرض للبيع هنا حالياً.'),
  districtBeforeYouBuy: s('Before you buy', 'قبل الشراء'),
  districtOthers: s('Other districts', 'أحياء أخرى'),
  districtAskTitle: s('Looking for something else in {place}?', 'تبحث عن عقار آخر في {place}؟'),
  districtAskText: s('Tell Bona on WhatsApp the size and budget you have in mind.', 'اكتب لبونا عبر واتساب المساحة والميزانية اللتين تريدهما.'),
  districtWaMessage: s('Hello Bona, I am looking for a property to buy in {place}, Jeddah.\n{url}', 'السلام عليكم، أبحث عن عقار للشراء في {place}، جدة.\n{url}'),

  // Listing detail
  reference: s('Reference', 'الرقم المرجعي'),
  bedrooms: s('Bedrooms', 'غرف النوم'),
  bathrooms: s('Bathrooms', 'دورات المياه'),
  builtArea: s('Built area', 'مساحة البناء'),
  plot: s('Plot', 'مساحة الأرض'),
  yearBuilt: s('Year built', 'سنة البناء'),
  floors: s('Floors', 'الأدوار'),
  sqm: s('sqm', 'م²'),
  bedsShort: s('bd', 'غرفة'),
  bathsShort: s('ba', 'حمّام'),
  highlights: s('Highlights', 'المميزات'),
  brochure: s('Download brochure', 'تحميل الكتيّب'),
  virtualTour: s('Virtual tour', 'جولة افتراضية'),
  enquireWhatsApp: s('Enquire on WhatsApp', 'استفسر عبر واتساب'),
  enquiryPanelText: s('One message: Bona’s AI assistant answers straight away, and a principal follows up personally.', 'رسالة واحدة: تردّ مساعدة بونا الذكية، التي تعمل بالذكاء الاصطناعي، فوراً، ويتابع معك أحد شركاء الدار بنفسه.'),
  similarResidences: s('Similar residences', 'مساكن مشابهة'),
  sold: s('Sold', 'مباع'),
  reserved: s('Reserved', 'محجوز'),
  gallery: s('Gallery', 'معرض الصور'),
  viewAllPhotos: s('View all photos', 'عرض كل الصور'),
  openGallery: s('Open gallery', 'فتح المعرض'),
  previousImage: s('Previous image', 'الصورة السابقة'),
  nextImage: s('Next image', 'الصورة التالية'),
  close: s('Close', 'إغلاق'),
  aboutThisResidence: s('About this residence', 'عن هذا المسكن'),
  unitsAndPrices: s('Units and prices', 'الوحدات والأسعار'),
  unitTypeCol: s('Type', 'النوع'),
  unitAreaCol: s('Area (sqm)', 'المساحة بالمتر المربع'),
  unitFromCashCol: s('From (cash)', 'السعر النقدي ابتداءً من'),
  unitAvailableCol: s('Available', 'المتاح'),
  unitsAllRow: s('All units', 'جميع الوحدات'),
  unitsSheetNote: s('Cash prices and availability from the developer’s unit sheet dated {date}. The developer also offers instalment plans; ask us for the schedule for a specific unit.', 'أسعار الكاش والتوافر من كشف وحدات المطور بتاريخ {date}. يقدم المطور أيضاً خطط تقسيط، واسألنا عن جدول السداد لوحدة بعينها.'),
  keyFacts: s('Key facts', 'معلومات أساسية'),
  factDeveloper: s('Developer', 'المطور'),
  factHandover: s('Expected handover', 'التسليم المتوقع'),
  factUnitsAvailable: s('Units available', 'الوحدات المتاحة'),
  factUnitsOfTotal: s('{n} of {total}', '{n} من {total}'),
  factBuildings: s('Buildings', 'المباني'),
  faqSectionTitle: s('Questions', 'أسئلة شائعة'),
  // Unit models from a development brochure (UnitModels.astro)
  residencesPrices: s('Residences & prices', 'النماذج والأسعار'),
  // A listing priced by the developer's unit sheet (units.json): the models table carries no prices, and points to the sheet's table.
  residences: s('Residences', 'النماذج'),
  residencesTableLabel: s('Residences table', 'جدول النماذج'),
  modelsSheetNote: s('Cash prices and availability by unit type are in {link} below.', 'أسعار الكاش والتوافر حسب نوع الوحدة في قسم {link} أدناه.'),
  layoutCol: s('Layout', 'النموذج'),
  bedroomsCol: s('Bedrooms', 'غرف النوم'),
  bathroomsCol: s('Bathrooms', 'دورات المياه'),
  areaCol: s('Area', 'المساحة'),
  priceCol: s('Price', 'السعر'),
  rentCol: s('Rent', 'الإيجار'),
  sakaniCol: s('Sakani price', 'سعر مستفيدي الدعم'),
  planCol: s('Plan', 'المخطط'),
  viewPlan: s('View plan', 'عرض المخطط'),
  planAlt: s('{name} floor plan', 'مخطط {name}'),
  studio: s('Studio', 'استوديو'),
  modelsTableLabel: s('Residences & prices table', 'جدول النماذج والأسعار'),
  onRequestShort: s('On request', 'عند الطلب'),
  modelsPricesNote: s('Prices as printed in the developer’s brochure.', 'الأسعار كما وردت في كتيب المطوّر.'),
  modelsSakaniNote: s('The Sakani price applies to housing-support beneficiaries.', 'سعر مستفيدي الدعم مخصص لمستفيدي برنامج سكني.'),
  amenitiesHeading: s('Amenities', 'المرافق'),
  nearbyHeading: s('Nearby', 'بالقرب'),
  warrantiesHeading: s('Warranties', 'الضمانات'),
  listingWaMessage: s('Hello Bona, I’m interested in {title} ({id}) — {url}', 'مرحباً بونا، أرغب في الاستفسار عن {title} ({id}) — {url}'),

  // About
  aboutTitle: s('The house', 'الدار'),
  aboutMetaTitle: s('About Bona, a private real estate boutique in Jeddah', 'عن بونا، بوتيك عقاري خاص في جدة'),
  aboutMetaDesc: s('Bona is an independent luxury real estate boutique in Jeddah: a small, curated portfolio and principal-level handling, in Saudi Arabia and abroad.', 'بونا بوتيك عقاري فاخر مستقل في جدة، بمحفظة صغيرة منتقاة وتعامل على مستوى الشركاء، يعمل في المملكة وخارجها عبر وسيط مرخّص من الهيئة العامة للعقار.'),

  // Sell
  sellTitle: s('Sell with Bona', 'بِع مع بونا'),
  sellMetaTitle: s('Sell your home with Bona, Jeddah', 'بِع منزلك مع بونا، جدة'),
  sellMetaDesc: s('Discreet marketing, qualified buyers, an off-market network and one point of contact. List your villa, penthouse or apartment with Bona in Jeddah.', 'تسويق بتحفّظ ومشترون جادّون وشبكة خارج السوق وجهة تواصل واحدة. اعرض فيلتك أو البنتهاوس أو شقتك مع بونا في جدة، وسنتواصل معك شخصياً.'),
  howItWorks: s('How it works', 'كيف نعمل'),
  sellerEnquiry: s('Tell us about your property', 'أخبرنا عن عقارك'),

  // Contact
  contactTitle: s('Contact', 'تواصل معنا'),
  contactMetaTitle: s('Contact Bona, Jeddah', 'تواصل مع بونا، جدة'),
  contactMetaDesc: s('Reach Bona on WhatsApp or by phone, Sunday to Thursday 10:00–19:00. Viewings and meetings in Jeddah by appointment; every enquiry gets a personal reply.', 'تواصل مع بونا عبر واتساب أو الهاتف، من الأحد إلى الخميس 10:00–19:00. المعاينات واللقاءات في جدة بموعد مسبق، ونردّ على كل استفسار خاص بأنفسنا.'),
  contactIntro: s('Write to us the way you would write to a friend who happens to know every good house in Jeddah.', 'راسلنا كما تراسل صديقاً يعرف كل بيت جيد في جدة.'),
  phone: s('Phone', 'الهاتف'),
  email: s('Email', 'البريد الإلكتروني'),
  hours: s('Hours', 'ساعات العمل'),
  sendMessage: s('Send a message', 'أرسل رسالة'),

  // Forms
  formName: s('Your name', 'الاسم'),
  formPhone: s('Phone or WhatsApp number', 'رقم الجوال أو واتساب'),
  formInterest: s('I would like to', 'أرغب في'),
  interestBuy: s('Buy', 'الشراء'),
  interestSell: s('Sell', 'البيع'),
  interestRent: s('Rent', 'الإيجار'),
  formPropertyType: s('Property type', 'نوع العقار'),
  formBudget: s('Budget or preferred location', 'الميزانية أو الموقع المفضّل'),
  formLocation: s('Property location', 'موقع العقار'),
  formRef: s('Property reference', 'الرقم المرجعي للعقار'),
  formMessage: s('Message', 'رسالتك'),
  formOptional: s('optional', 'اختياري'),
  formSubmit: s('Send via WhatsApp', 'إرسال عبر واتساب'),
  formNote: s('Your message opens in WhatsApp. We keep a copy of your enquiry so a principal can follow it up.', 'تُفتح رسالتك في واتساب. ونحتفظ بنسخة من استفسارك ليتابعه أحد شركاء الدار.'),
  formErrName: s('Please enter your name.', 'يرجى إدخال الاسم.'),
  formErrPhone: s('Please enter a valid phone number, with the country code if outside Saudi Arabia.', 'يرجى إدخال رقم جوال صحيح، مع رمز الدولة إن كان خارج السعودية.'),
  formThanks: s('Thank you. WhatsApp should open with your message ready to send.', 'شكراً لك. سيُفتح واتساب ورسالتك جاهزة للإرسال.'),
  formThanksFallback: s('If it didn’t open, use the button below.', 'إن لم يُفتح، استخدم الزر أدناه.'),
  formOpenWhatsApp: s('Open WhatsApp', 'فتح واتساب'),
  formGreeting: s('Hello Bona,', 'مرحباً بونا،'),
  formSeparator: s(': ', ': '),
  labelName: s('Name', 'الاسم'),
  labelPhone: s('Phone', 'الجوال'),
  labelInterest: s('Interest', 'الغرض'),
  labelType: s('Type', 'النوع'),
  labelBudget: s('Budget / location', 'الميزانية / الموقع'),
  labelLocation: s('Location', 'الموقع'),
  labelRef: s('Reference', 'المرجع'),
  labelMessage: s('Message', 'الرسالة'),
  sentFrom: s('Sent from', 'مُرسَلة من'),

  // Home — kind sections
  housesTitle: s('Houses', 'منازل'),
  housesIntro: s('Villas, mansions and private houses we are representing at the moment.', 'فلل وقصور ومنازل خاصة نمثّلها حالياً.'),
  viewAllHouses: s('All houses', 'جميع المنازل'),
  apartmentsTitle: s('Apartments', 'شقق'),
  apartmentsIntro: s('Penthouses, branded residences and apartments, in Jeddah and beyond.', 'بنتهاوس ومساكن بعلامات عالمية وشقق، في جدة وخارجها.'),
  viewAllApartments: s('All apartments', 'جميع الشقق'),
  landTitle: s('Land', 'أراضٍ'),
  landIntro: s('Residential and development plots in and around Jeddah.', 'أراضٍ سكنية وتطويرية في جدة وما حولها.'),
  viewAllLand: s('All land', 'جميع الأراضي'),
  scrollCue: s('Scroll', 'مرّر'),
  heroSlideshow: s('Featured residences', 'مساكن مميّزة'),

  // Properties — kind pages
  housesPageTitle: s('Villas and houses for sale in Jeddah and beyond', 'فلل ومنازل للبيع في جدة وخارجها'),
  housesPageHeading: s('Houses', 'المنازل'),
  housesPageIntro: s('Villas, mansions, duplexes and private houses represented by Bona: for sale, for rent and off-plan.', 'فلل وقصور ودوبلكس ومنازل خاصة تمثّلها بونا: للبيع وللإيجار وعلى الخارطة.'),
  housesPageMetaDesc: s('Villas, mansions, duplexes and private houses in Jeddah and beyond, represented by Bona. Browse the homes on offer and enquire about any on WhatsApp.', 'فلل وقصور ودوبلكس ومنازل خاصة في جدة وخارجها تمثّلها بونا. تصفّح المنازل المعروضة واستفسر عن أي منها مباشرة عبر واتساب.'),
  apartmentsPageTitle: s('Apartments for sale in Jeddah and beyond', 'شقق للبيع في جدة وخارجها'),
  apartmentsPageHeading: s('Apartments', 'الشقق'),
  apartmentsPageIntro: s('Apartments, penthouses and units in branded developments, in Jeddah, Riyadh and abroad.', 'شقق وبنتهاوس ووحدات في مشاريع بعلامات عالمية، في جدة والرياض وخارج المملكة.'),
  apartmentsPageMetaDesc: s('Apartments, penthouses and units in branded developments in Jeddah, Riyadh and abroad, represented by Bona. Browse the homes and enquire on WhatsApp.', 'شقق وبنتهاوس ووحدات في مشاريع بعلامات عالمية في جدة والرياض وخارج المملكة، تمثّلها بونا. تصفّح المعروض واستفسر عبر واتساب.'),
  mapDrawings: s('Map drawings:', 'خرائط مرسومة:'),
  landPageTitle: s('Land & Plots for Sale in Jeddah', 'أراضٍ وقطع للبيع في جدة'),
  landPageIntro: s('Plots for private houses and development projects in Jeddah, each with maps of its location.', 'قطع أراضٍ للمنازل الخاصة ومشاريع التطوير في جدة، مع خرائط لموقع كل قطعة.'),
  landPageMetaDesc: s('Residential plots and development land for sale in Jeddah, represented by Bona, each with maps of its location. Ask us on WhatsApp for plot details.', 'قطع أراضٍ سكنية وأراضٍ للتطوير في جدة تمثّلها بونا، مع خرائط لموقع كل قطعة. اطلب تفاصيل أي قطعة مباشرة عبر واتساب.'),
  landOffMarketTitle: s('Beyond what is listed', 'أراضٍ خارج السوق'),
  landOffMarketText: s(
    'Bona also holds a further selection of larger land, kept off-market out of respect for its owners. Write to us and a principal will share what is available, in confidence.',
    'تحتفظ بونا أيضاً بمجموعة إضافية من الأراضي الكبيرة، خارج السوق احتراماً لملّاكها. راسلنا وسيشارك أحد شركاء الدار ما هو متاح، بسرية تامة.'
  ),
  landOffMarketCta: s('Enquire about off-market land', 'استفسر عن الأراضي خارج السوق'),
  landOffMarketMessage: s('Hello Bona, I’m interested in your off-market land portfolio.', 'مرحباً بونا، أرغب في الاستفسار عن محفظة الأراضي خارج السوق لديكم.'),
  videoSectionTitle: s('Video', 'الفيديو'),
  videoIntro: s('A walkthrough of the residence, as filmed on site.', 'جولة مصوّرة في المسكن كما صُوّرت في الموقع.'),
  videoLabel: s('Video {n} — {title}', 'الفيديو {n} — {title}'),
  buildingsPageTitle: s('Buildings', 'العمارات'),
  buildingsPageIntro: s('Residential and mixed-use buildings offered as whole assets.', 'عمارات سكنية ومتعددة الاستخدام تُعرض كأصول كاملة.'),
  buildingsPageMetaDesc: s('Residential, mixed-use and office buildings and units represented by Bona. Enquire on WhatsApp for the details and viewing times of any property here.', 'عمارات ومكاتب ووحدات سكنية وتجارية ومتعددة الاستخدام تمثّلها بونا. استفسر عبر واتساب عن تفاصيل أي عقار معروض هنا ومواعيد معاينته.'),
  viewPill: s('View', 'عرض'),
  project: s('Project', 'المشروع'),
  developer: s('Developer', 'المطوّر'),
  unit: s('Unit', 'الوحدة'),
  floor: s('Floor', 'الدور'),
  block: s('Block', 'المبنى'),
  openMap: s('Open location in Google Maps', 'فتح الموقع في خرائط جوجل'),

  // Map
  listingMapTitle: s('Where it is', 'أين يقع'),
  showMap: s('Show the map', 'إظهار الخريطة'),
  listingMapFrameTitle: s('Map of {title}', 'خريطة {title}'),
  mapExact: s('Exact location', 'الموقع الدقيق'),
  mapApprox: s('Approximate — district only', 'تقريبي — الحي فقط'),
  mapExactNote: s('The pin is the location given by the developer.', 'الدبوس هو الموقع كما حدده المطوّر.'),
  mapApproxNote: s('The pin marks the district, not the residence itself. Ask us for the exact address.', 'يشير الدبوس إلى الحي وليس إلى المسكن نفسه. اسألنا عن العنوان الدقيق.'),

  // Matterport / tours
  tour3dTitle: s('Walk through in 3D', 'تجوّل في العقار بتقنية ثلاثية الأبعاد'),
  tour3dIntro: s('A Matterport scan of the residence. Move from room to room, look around and measure, before you visit.', 'مسح ماتربورت للمسكن. تنقّل بين الغرف وانظر حولك وقِس الأبعاد، قبل الزيارة.'),
  playTour: s('Start the 3D tour', 'ابدأ الجولة ثلاثية الأبعاد'),
  openInMatterport: s('Open in Matterport', 'فتح في ماتربورت'),
  tourFrameTitle: s('3D tour of {title}', 'جولة ثلاثية الأبعاد في {title}'),
  badge3d: s('3D tour', 'جولة ثلاثية الأبعاد'),
  toursTitle: s('Virtual tours', 'جولات افتراضية'),
  toursIntro: s('Walk through these residences in 3D before you visit. New tours are added as homes are scanned.', 'تجوّل في هذه المساكن بتقنية ثلاثية الأبعاد قبل زيارتها. تُضاف جولات جديدة كلما صُوّر منزل.'),
  toursMetaTitle: s('Virtual 3D tours of homes in Jeddah', 'جولات افتراضية ثلاثية الأبعاد لمنازل في جدة'),
  toursMetaDesc: s('Matterport 3D walkthroughs of villas, apartments and residences represented by Bona in Jeddah. Explore room by room before you visit.', 'جولات ماتربورت ثلاثية الأبعاد في فلل وشقق ومساكن تمثّلها بونا في جدة. تنقّل بين الغرف واستكشف كل مسكن من هاتفك قبل أن تحجز موعد المعاينة.'),
  toursEmpty: s('No virtual tours are available at the moment. New scans are added regularly.', 'لا تتوفر جولات افتراضية حالياً. تُضاف جولات جديدة بانتظام.'),

  // FAQ
  navFaq: s('FAQ', 'أسئلة شائعة'),
  navJournal: s('Notes', 'ملاحظات'),
  journalFaqLink: s('The short answer is on the questions page.', 'الإجابة المختصرة في صفحة الأسئلة.'),
  faqMetaTitle: s('Buying property in Jeddah — frequently asked questions', 'شراء عقار في جدة — الأسئلة الشائعة'),
  faqMetaDesc: s('Can non-Saudis buy in Jeddah, what RETT and brokerage fees apply, how viewings and Najiz transfers work: plain answers from Bona and its licensed broker.', 'هل يستطيع غير السعوديين الشراء في جدة، وما ضريبة التصرفات العقارية وأتعاب الوساطة، وكيف تتم المعاينة والإفراغ عبر ناجز — إجابات من بونا ووسيطها المرخّص.'),
  faqStillAsking: s('Still deciding?', 'ما زلت تفاضل؟'),
  faqStillAskingBody: s('If your question is about one particular home — its zone status, its deed, its payment schedule — send us the reference on WhatsApp and you will get an answer about that home, not a general one.', 'إن كان سؤالك عن منزل بعينه — وضعه النظامي، أو صكّه، أو جدول دفعاته — فأرسل لنا رقمه على واتساب لتصلك إجابة عن ذلك المنزل تحديداً، لا إجابة عامة.'),

  // Privacy
  privacyMetaDesc: s('How Bona handles the personal information you share with us, on this site, on WhatsApp and by phone.', 'كيف تتعامل بونا مع المعلومات الشخصية التي تشاركها معنا، على هذا الموقع وعبر واتساب والهاتف.'),
  lastUpdated: s('Last updated', 'آخر تحديث'),
  onThisPage: s('On this page', 'في هذه الصفحة'),
  privacyContactTitle: s('Questions about your data', 'أسئلة حول بياناتك'),
  privacyEmpty: s('The full policy is being finalised. Until then: we store nothing on this site; enquiries open in WhatsApp and are handled personally.', 'يجري إعداد السياسة الكاملة. حتى ذلك الحين: لا نخزّن شيئاً على هذا الموقع؛ تُفتح الاستفسارات في واتساب وتُعالَج شخصياً.'),

  // About us (data-driven)
  aboutH1: s('A private house for exceptional homes', 'دار خاصة للمنازل الاستثنائية'),
  aboutStatementFallback: s('Bona takes its name from the Latin for good things: property, in the oldest sense of the word. We are an independent real estate boutique in Jeddah, deliberately small, representing a handful of homes at a time.', 'تستمدّ بونا اسمها من الكلمة اللاتينية Bona، أي «الأشياء الطيّبة»: الملكية بمعناها الأقدم. نحن بوتيك عقاري مستقل في جدة، صغير عن قصد، يمثّل عدداً محدوداً من المنازل في كل مرة.'),
  ourStory: s('Our story', 'قصتنا'),
  ourValues: s('What we stand for', 'ما نؤمن به'),
  thePrincipals: s('The principals', 'الشركاء'),
  principalsIntro: s('The people who will answer your message.', 'الأشخاص الذين سيردّون على رسالتك.'),
  falLicence: s('FAL licence', 'رخصة فال'),
  inNumbers: s('In numbers', 'بالأرقام'),
  aboutClosing: s('If you are thinking about a home, or about selling one, the conversation costs nothing and stays between us.', 'إن كنت تفكّر في منزل، أو في بيع منزل، فالمحادثة لا تكلّف شيئاً وتبقى بيننا.'),
  contactUs: s('Contact us', 'تواصل معنا'),

  // Gallery strip / lightbox
  galleryProgress: s('Gallery position', 'موضع المعرض'),
  thumbnails: s('Thumbnails', 'الصور المصغّرة'),
  goToImage: s('Go to image {n}', 'الانتقال إلى الصورة {n}'),

  // Concierge: the chat with Bona's AI assistant on the website, with no personal name (design 2026-11-26 §10), and a
  // "Call us" link to Bona's phone line where the browser voice call was (PLAN T28). Shared by the panel markup and its
  // client script.
  conciergeOpen: s('Concierge', 'الكونسيرج'),
  conciergeRole: s('Bona concierge', 'كونسيرج بونا'),
  conciergeClose: s('Close the concierge', 'إغلاق الكونسيرج'),
  conciergeCallUs: s('Call our AI assistant', 'اتصل بمساعدتنا الذكية'),
  conciergeCallUsNote: s('answers 24/7', 'ترد على مدار الساعة'),
  // The website voice call (design 2026-12-12): "Talk to our AI now" in the bar, with the phone line as its second line,
  // and the call view. Named conciergeTalk*, never conciergeCall* (the old Retell call's keys stay retired).
  conciergeTalkNow: s('Talk to our AI now', 'تحدّث مع مساعدتنا الآن'),
  conciergeTalkNote: s('in your browser', 'من متصفحك'),
  conciergeOrCall: s('or call', 'أو اتصل على'),
  conciergeTalkConnecting: s('Connecting…', 'جارٍ الاتصال…'),
  conciergeTalkPermission: s('Allow the microphone to start the call', 'اسمح باستخدام الميكروفون لبدء المكالمة'),
  conciergeTalkListening: s('Listening', 'أسمعك'),
  conciergeTalkSpeaking: s('Speaking', 'أتكلم'),
  conciergeTalkMute: s('Mute', 'كتم'),
  conciergeTalkEnd: s('End call', 'إنهاء المكالمة'),
  conciergeTalkEnded: s('Call ended', 'انتهت المكالمة'),
  // The call dropped while the screen was off or the page hidden (Android Chrome ends it soon after the power button).
  conciergeTalkEndedHidden: s('The call ended while your screen was off. Tap “Talk to our AI now” to call again.', 'انتهت المكالمة أثناء إطفاء الشاشة. اضغط «تحدّث مع مساعدتنا الآن» للاتصال من جديد.'),
  conciergeTalkMicBlocked: s('Microphone blocked. Allow it, or call us:', 'الميكروفون مقفل. اسمح به أو اتصل بنا:'),
  conciergeTalkFailed: s('Could not connect. Call us:', 'تعذّر الاتصال. اتصل بنا:'),
  conciergeTalkBusy: s('Voice calls are busy right now. Call us:', 'المكالمات الصوتية مشغولة الآن. اتصل بنا:'),
  conciergeTalkBack: s('Back to chat', 'العودة إلى المحادثة'),
  conciergeTalkRecordNote: s('AI assistant · a text record of the call is kept', 'مساعدة ذكية · نحتفظ بنص مكتوب للمكالمة'),
  conciergeTalkTime: s('Call time', 'مدة المكالمة'),
  conciergeConversation: s('Conversation with Bona’s AI assistant', 'المحادثة مع مساعدة بونا الذكية'),
  conciergeYou: s('You', 'أنت'),
  conciergeTyping: s('Bona’s assistant is typing', 'مساعدة بونا تكتب'),
  conciergeInputLabel: s('Write to Bona’s assistant', 'اكتب إلى مساعدة بونا'),
  conciergePlaceholder: s('Ask about a home, a district, a viewing…', 'اسأل عن منزل أو حي أو موعد معاينة…'),
  conciergeSend: s('Send', 'إرسال'),
  conciergeNewConversation: s('New conversation', 'محادثة جديدة'),
  conciergeOpening: s('Opening the page…', 'جارٍ فتح الصفحة…'),
  conciergeRestarted: s('The assistant restarted and does not remember your earlier messages.', 'أُعيد تشغيل المساعد، ولا يتذكر رسائلك السابقة.'),
  conciergeQuickViewing: s('Book a viewing', 'حجز معاينة'),
  conciergeQuickHuman: s('Talk to a person', 'التحدّث مع شخص'),
  conciergeQuickHousesMsg: s('Show me the houses you represent.', 'أرني المنازل التي تمثّلونها.'),
  conciergeQuickApartmentsMsg: s('Show me the apartments you represent.', 'أرني الشقق التي تمثّلونها.'),
  conciergeQuickViewingMsg: s('I would like to book a viewing.', 'أرغب في حجز موعد لمعاينة عقار.'),
  conciergeQuickHumanMsg: s('I would like to speak with someone from Bona.', 'أرغب في التحدّث مع أحد من بونا.'),
  conciergeOfflineTitle: s('Bona’s assistant is resting', 'مساعدة بونا في استراحة'),
  conciergeOfflineText: s('The concierge is not reachable at the moment. Write to us on WhatsApp; ask for a person there and one of us will reply.', 'الكونسيرج غير متاح في هذه اللحظة. راسلنا عبر واتساب، واطلب التحدث إلى شخص ليردّ عليك أحدنا.'),
  conciergeRetry: s('Try again', 'إعادة المحاولة'),
  conciergeAskDana: s('Ask the AI assistant', 'اسأل المساعدة الذكية'),
  conciergeAskAboutHome: s('Ask the AI assistant about this home', 'اسأل المساعدة الذكية عن هذا المنزل'),
  conciergeAskAboutHomeMsg: s('Tell me about {title} ({id}).', 'حدّثيني عن {title} ({id}).'),
  conciergeAiNote: s('This is Bona’s AI assistant. Conversations may be stored for quality.', 'هذه مساعدة بونا الذكية، وتعمل بالذكاء الاصطناعي. قد تُحفظ المحادثات لأغراض الجودة.'),

  // 404
  notFoundTitle: s('This page has moved on', 'هذه الصفحة لم تعد هنا'),
  notFoundText: s('The address may have changed, or the residence is no longer listed.', 'ربما تغيّر العنوان، أو لم يعد المسكن معروضاً.'),
  backHome: s('Back to the home page', 'العودة إلى الرئيسية'),
  browseProperties: s('Browse properties', 'تصفّح العقارات'),

  // Consent banner (PDPL) — Consent.astro, footer link
  consentTitle: s('Your privacy', 'خصوصيتك'),
  consentText: s(
    'We use cookies to measure visits and improve our advertising. Essential cookies keep the site working; the rest load only with your consent, and you can change your mind at any time from the footer.',
    'نستخدم ملفات تعريف الارتباط لقياس الزيارات وتحسين الإعلانات. الملفات الضرورية تُبقي الموقع يعمل، أما البقية فلا تُحمَّل إلا بموافقتك، ويمكنك تغيير اختيارك في أي وقت من أسفل الصفحة.'
  ),
  consentAccept: s('Accept all', 'قبول الكل'),
  consentEssential: s('Essential only', 'الضرورية فقط'),
  consentSettings: s('Cookie settings', 'إعدادات ملفات تعريف الارتباط'),
  consentPrivacy: s('Privacy and cookies', 'الخصوصية وملفات تعريف الارتباط'),

  // REGA advertising block on listing pages (RegaBlock.astro)
  regaAdvertiser: s('Advertiser', 'المُعلن'),
  regaFal: s('FAL licence', 'رخصة فال'),
  regaAdLicence: s('Advertising licence', 'رخصة الإعلان العقاري'),
  regaValidUntil: s('valid until', 'سارية حتى'),
  regaWafi: s('Wafi project licence', 'رخصة مشروع وافي'),
  regaVerify: s('Verify', 'تحقق'),
} as const;

export type UiKey = keyof typeof ui;

/** Replace {placeholders} in a UI string. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
}

/** Arabic-aware count phrases. Forms: one/two/few(3–10)/many(11+)/other; falls back to EN "{n} unit(s)". */
const countForms: Record<string, { en: [string, string]; ar: { zero: string; one: string; two: string; few: string; many: string; other: string } }> = {
  residence: { en: ['residence', 'residences'], ar: { zero: 'لا توجد عقارات', one: 'عقار واحد', two: 'عقاران', few: '{n} عقارات', many: '{n} عقاراً', other: '{n} عقار' } },
  bed: { en: ['bd', 'bd'], ar: { zero: 'بلا غرف', one: 'غرفة واحدة', two: 'غرفتان', few: '{n} غرف', many: '{n} غرفة', other: '{n} غرفة' } },
  bath: { en: ['ba', 'ba'], ar: { zero: 'بلا حمّامات', one: 'حمّام واحد', two: 'حمّامان', few: '{n} حمّامات', many: '{n} حمّاماً', other: '{n} حمّام' } },
  photo: { en: ['photo', 'photos'], ar: { zero: 'لا توجد صور', one: 'صورة واحدة', two: 'صورتان', few: '{n} صور', many: '{n} صورة', other: '{n} صورة' } },
  map: { en: ['map', 'maps'], ar: { zero: 'لا توجد خرائط', one: 'خريطة واحدة', two: 'خريطتان', few: '{n} خرائط', many: '{n} خريطة', other: '{n} خريطة' } },
  // Unit models (UnitModels.astro). Zero bedrooms reads as ui.studio there, so the zero forms are not shown.
  bedroom: { en: ['bedroom', 'bedrooms'], ar: { zero: 'استوديو', one: 'غرفة نوم واحدة', two: 'غرفتا نوم', few: '{n} غرف نوم', many: '{n} غرفة نوم', other: '{n} غرفة نوم' } },
  bathroom: { en: ['bathroom', 'bathrooms'], ar: { zero: 'بلا دورات مياه', one: 'دورة مياه واحدة', two: 'دورتا مياه', few: '{n} دورات مياه', many: '{n} دورة مياه', other: '{n} دورة مياه' } },
};
export function count(n: number, unit: keyof typeof countForms, locale: Locale): string {
  const f = countForms[unit];
  if (locale !== 'ar') return `${n} ${n === 1 ? f.en[0] : f.en[1]}`;
  const cat = new Intl.PluralRules('ar').select(n) as keyof typeof f.ar;
  return (f.ar[cat] ?? f.ar.other).replace('{n}', String(n));
}
/** Serialisable AR plural forms for client scripts (data-attributes). */
export function countForms_(unit: keyof typeof countForms) { return countForms[unit]; }
