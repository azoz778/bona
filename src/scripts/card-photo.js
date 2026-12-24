/* The photo that flies from a card into the listing page and back (transition:name in ListingCard and Gallery). Each place
   takes the file that fits it (src/lib/pictures.mjs), so at the page swap the new one is often still on its way and the
   photo flew into an empty box (24 Dec 2026). Until it has arrived, the file that was on the screen stands behind it:
   the same photo at the same place, only a little softer or finer for some tenths of a second. */
const loaded = (img) => (img?.currentSrc && img.complete && img.naturalWidth > 0 ? img : undefined);

/** `from` and `to` are the addresses of the page that goes and the page that comes (astro:before-swap). */
export function carryPhoto(oldPage, newPage, from, to) {
  const cards = (page, url) => [...page.querySelectorAll('[data-listing] a[href] img')].filter((i) => new URL(i.closest('a').getAttribute('href'), url).pathname === url.pathname);
  const gallery = (page) => page.querySelector('[data-strip] img');
  const lay = (file, img) => { if (file && img) img.style.background = `url("${file.currentSrc.replace(/["\\\n]/g, encodeURIComponent)}") ${img.style.objectPosition || 'center'} / cover no-repeat`; };
  lay(cards(oldPage, to).find(loaded), gallery(newPage));
  const shown = loaded(gallery(oldPage));
  if (shown) for (const card of cards(newPage, from)) lay(shown, card);
}
