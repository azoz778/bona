/**
 * `GET /dashboard/day/photo/:listingId[/:number][/large]`: a photo of a published listing, from our own address, because the page CSP
 * loads images from nowhere else. Without a number it is the first one. The caller names a listing and a number, never an address: the
 * address is the listing's own in the inventory, and lib/thumb-proxy.mjs boxes the fetch in (fixed hosts, https, size, time, type by
 * the first bytes). It is a photo of a home on the public site, so the browser may keep it for a day; never a photo of a person.
 *
 * Sizes are files the public site already has (src/lib/pictures.mjs): the small copy of its lists (a satellite picture of land has
 * none, so the 800 px one, half the weight), and for `large` the 1200 px one. The original stands behind both, for a photo that is
 * smaller than that size.
 */
import { createThumbProxy } from '../../thumb-proxy.mjs';

const PHOTO_PATH = /^\/dashboard\/day\/photo\/([A-Za-z0-9-]{1,40})(?:\/([1-9][0-9]?))?(\/large)?$/;
export const PHOTO_MAX_BYTES = 700 * 1024;

const stem = (address) => address.replace(/\.[a-z0-9]+$/i, '');
/** The addresses to try for one photo, best first. */
function sources(image, large) {
  if (!image?.src) return [];
  const own = image.src.startsWith('/');
  if (!large) return image.thumb ? [image.thumb, image.src] : [...(own ? [`/pictures${stem(image.src)}-800.webp`] : []), image.src];
  if (own) return [`/pictures${stem(image.src)}-1200.webp`, image.src];
  return [...(image.thumb ? [`${stem(image.thumb)}-1200.webp`] : []), image.src];
}

export function createDayPhoto({ inventory, siteUrl = null, now, proxy = null, headers, sendJson }) {
  const photos = proxy ?? createThumbProxy({ siteUrl, now, maxBytes: PHOTO_MAX_BYTES });
  /** Answers a photo address and returns true; false when `p` is another address. */
  return async function photo({ req, res, p }) {
    const m = PHOTO_PATH.exec(p);
    if (!m) return false;
    const listing = inventory?.exact?.(m[1]) ?? null;
    const n = Number(m[2] ?? 1);
    const list = sources(listing?.images?.[n - 1], Boolean(m[3]));
    let out = { ok: false };
    for (let i = 0; i < list.length && !out.ok; i += 1) {
      // The key names the photo, its size and the file: the proxy gives everyone who waits for one key the same bytes.
      out = await photos.get(`${listing.id}/${n}${m[3] ?? ''}/${i}`, list[i]);
      if (out.error === 'unreachable') break;
    }
    if (!out.ok) { sendJson(res, 404, { error: 'no_photo' }); return true; }
    res.writeHead(200, { ...headers, 'Content-Type': out.type, 'Content-Length': out.bytes.length, 'Cache-Control': 'private, max-age=86400' });
    res.end(req.method === 'HEAD' ? undefined : out.bytes);
    return true;
  };
}
