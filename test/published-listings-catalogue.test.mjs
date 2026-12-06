// bona-api serves each listing's price and status as the LIVE site shows them, read from the built
// dist/social-catalogue.json (services/api/lib/published-listings.mjs), and serves no listing the catalogue leaves
// out. This holds the contract from the site's side: the catalogue the build publishes is one bona-api accepts whole
// (parseCatalogue refuses a catalogue in part), and it lists every listing the site was built from, with that
// listing's price and status. In the deploy the TK sync has already edited listings.json, so the built catalogue
// carries the synced prices: exactly what bona-api then quotes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { applyPublished, parseCatalogue } from '../services/api/lib/published-listings.mjs';

const read = (rel) => JSON.parse(fs.readFileSync(new URL(rel, import.meta.url), 'utf8'));

test("bona-api accepts the built catalogue whole, and it serves every listing the site was built from at the site's price and status", () => {
  const byId = parseCatalogue(read('../dist/social-catalogue.json'));
  const listings = read('../src/data/listings.json');
  assert.deepEqual([...byId.keys()].sort(), listings.map((l) => l.id).sort(), 'the catalogue lists exactly the built listings');
  const served = applyPublished(listings, byId);
  assert.equal(served.length, listings.length, 'bona-api drops none of them');
  for (const l of listings) {
    assert.deepEqual(byId.get(l.id), { status: l.status, category: l.category, type: l.type, price: l.price ?? null },
      `${l.id}: the catalogue's price, status, category and type are the built ones`);
  }
});
