/**
 * `GET /dashboard/day/photo/:listingId` and `.../large`: the first photo of a published listing, from our own address, because the
 * page CSP loads images from nowhere else. The caller names a listing, never an address: the address is the listing's own in the
 * inventory, and lib/thumb-proxy.mjs boxes the fetch in (fixed hosts, https, size, time, type by the first bytes). `large` is the
 * photo itself (up to 700 KB: 14 of 58 were over 300 KB on 24 Dec 2026), the other one the small copy the site makes for its lists.
 * It is a photo of a home on the public site, so the browser may keep it for a day; never a photo of a person.
 */
import { createThumbProxy } from '../../thumb-proxy.mjs';

const PHOTO_PATH = /^\/dashboard\/day\/photo\/([A-Za-z0-9-]{1,40})(\/large)?$/;
export const PHOTO_MAX_BYTES = 700 * 1024;

export function createDayPhoto({ inventory, siteUrl = null, now, proxy = null, headers, sendJson }) {
  const photos = proxy ?? createThumbProxy({ siteUrl, now, maxBytes: PHOTO_MAX_BYTES });
  /** Answers a photo address and returns true; false when `p` is another address. */
  return async function photo({ req, res, p }) {
    const m = PHOTO_PATH.exec(p);
    if (!m) return false;
    const listing = inventory?.exact?.(m[1]) ?? null;
    const image = listing?.images?.[0] ?? null;
    const src = m[2] ? image?.src : (image?.thumb ?? image?.src);
    const out = src ? await photos.get(`${listing.id}${m[2] ?? ''}`, src) : { ok: false };
    if (!out.ok) { sendJson(res, 404, { error: 'no_photo' }); return true; }
    res.writeHead(200, { ...headers, 'Content-Type': out.type, 'Content-Length': out.bytes.length, 'Cache-Control': 'private, max-age=86400' });
    res.end(req.method === 'HEAD' ? undefined : out.bytes);
    return true;
  };
}
