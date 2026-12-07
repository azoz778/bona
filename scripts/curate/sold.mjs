// Curated listings marked sold (or otherwise not `available`) in scripts/curate/listings.source.mjs.
//
// build.mjs leaves them out of src/data/listings.json. The daily deploy does not re-run build.mjs:
// it runs scripts/sync-listings.mjs, which copies TK's status onto every row it finds, and TK's public
// list can still say "available" for a home the owner has sold (BONA-001, Durrat Al Arous, owner
// 2026-12-07). So a stale row that comes back into listings.json (a merge that keeps an old copy, a
// hand edit) would be republished. sync-listings.mjs drops such a row and validate.mjs (the deploy's
// last gate) refuses it, from this one rule.
import { LISTINGS } from './listings.source.mjs';

const CURATED_ID_RE = /^BONA-(\d{3})$/;

/**
 * The source status ('sold', 'reserved', ...) of a listings.json row whose curated source entry is
 * not available, matched by its positional id (BONA-NNN is LISTINGS[NNN - 1]) or by its slug; null
 * when the row is not a curated listing marked unavailable.
 */
export function soldInSource(row, listings = LISTINGS) {
  const m = CURATED_ID_RE.exec(String(row?.id ?? ''));
  const byId = m ? listings[Number(m[1]) - 1] : undefined;
  const bySlug = row?.slug ? listings.find((s) => s.slug === row.slug) : undefined;
  for (const s of [byId, bySlug]) {
    if (s && s.status !== 'available') return String(s.status || 'not available'); // blank or missing is not available either
  }
  return null;
}
