/* Page dates from the site's own data, for the WebPage JSON-LD (ListingPage.astro) and for the sitemap's <lastmod>
   (astro.config.mjs). One source, so the two never disagree.

   Why the sitemap needs it (index audit 2026-12-20): Google had read sitemap-0.xml last on 12 Dec and knew 99 of its
   150 URLs; 15 of the 16 listings published in Nov-Dec were "unknown" or "discovered - not indexed". A <lastmod>
   lets a crawler see which pages are new or changed. Google uses it only while it stays accurate, so a page whose
   data holds no date gets no <lastmod> at all: a guessed or build-time date would teach it to ignore the field. */
import { isSheetDate, liveSummary, recordFor } from './units-summary.mjs';

/** A listing page's WebPage dates (F2 part 2): published = listedAt (also its datePosted); modified only when a live
    developer sheet is on the page: the later of listedAt and the sheet date. `sheet` = liveSummary(...) or null. */
export function listingPageDates(listing, sheet) {
  const published = listing?.listedAt;
  const modified = sheet?.updated && published ? (sheet.updated > published ? sheet.updated : published) : undefined;
  return { published, modified };
}

/** pathname -> YYYY-MM-DD for the pages whose data has a date: every listing page (EN + AR) and the privacy notice.
    A date that is not a real calendar day, or is after `now` (UTC), is left out: the sitemap never claims a change
    that did not happen yet. */
export function sitemapLastmod({ listings, unitsData, privacy }, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const day = (d) => (isSheetDate(d) && d <= today ? d : undefined);
  const out = new Map();
  for (const l of listings ?? []) {
    if (!l?.slug) continue;
    const { published, modified } = listingPageDates(l, liveSummary(recordFor(unitsData, l.id), l, now));
    const d = day(modified) ?? day(published);
    if (!d) continue;
    out.set(`/properties/${l.slug}/`, d);
    out.set(`/ar/properties/${l.slug}/`, d);
  }
  const p = day(privacy?.updated);
  if (p) { out.set('/privacy/', p); out.set('/ar/privacy/', p); }
  return out;
}

/** @astrojs/sitemap `serialize` step: adds lastmod to an item whose path has a date, leaves every other item as is. */
export function withLastmod(item, lastmod) {
  const d = lastmod.get(new URL(item.url).pathname);
  return d ? { ...item, lastmod: d } : item;
}
