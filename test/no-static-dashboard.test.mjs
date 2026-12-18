import { existsSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
// The old static planning page (/dashboard/ on the public website) was deleted on 11 Dec 2026 (owner: "Delete it").
// The staff dashboard is the API's (api.bona-real-estate.com/dashboard/), not a page of this site.
const config = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8').match(/window\.BONA_TAGS=([^;]+);/)[1]);
test('the build has no static /dashboard/ page, and public pages retain the configured TikTok Pixel', () => {
  for (const dir of ['../dist/dashboard/', '../dist/ar/dashboard/']) assert.equal(existsSync(new URL(dir, import.meta.url)), false, `${dir} is built again`);
  assert.equal(config('../dist/index.html').tiktokPixel, 'DASP9PBC77U0AVP50NEG');
});
