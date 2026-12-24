/* The old addresses of listings that are off the site (src/data/moved-listings.json: slug -> the English path that
   answers the same wish), as Astro redirects for both languages. The site is static on GitHub Pages, so Astro writes one
   small page for each address: a meta refresh, a canonical link to the new page, noindex (docs.astro.build, `redirects`).

   Why (25 Dec 2026): ten apartments went at once, and their addresses are in Google and in clients' chats. Without this
   they answer 404. Name a listing here only when its address may stay public: never one whose advertising permission was
   withdrawn, and never a plot over the land cap. */

/** @param {Record<string, string>} moved  @param {{ slug?: string }[]} listings  what the site shows now
    @returns {Record<string, string>} */
export function movedRedirects(moved, listings) {
  const live = new Set(listings.map((l) => l.slug));
  return Object.fromEntries(Object.entries(moved)
    .filter(([slug]) => !live.has(slug)) // a redirect would win over the listing's own page
    .flatMap(([slug, to]) => [[`/properties/${slug}`, to], [`/ar/properties/${slug}`, `/ar${to}`]]));
}
