// 25 Dec 2026: BONA-026 (Dari II) said that Al Salamah is in central Jeddah; BONA-043 and the district page say north Jeddah.
// North is right: aqar.fm files the district under "شمال جدة", and Bayut's district guide says the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const listings = JSON.parse(read('src/data/listings.json'));

for (const id of ['BONA-026', 'BONA-043']) {
  test(`${id} puts Al Salamah in north Jeddah, in both languages`, (t) => {
    const l = listings.find((x) => x.id === id);
    if (!l || l.status === 'sold') return t.skip('off the site'); // the llms files leave a sold home out
    const full = read('public/llms-full.txt'), at = full.indexOf(`- ID: ${id} `);
    assert.ok(at > 0, `${id} is in llms-full.txt`);
    for (const s of [JSON.stringify(l), full.slice(at, full.indexOf('\n### ', at) + 1 || undefined)]) {
      assert.doesNotMatch(s, /central jeddah|وسط (?:مدينة )?جدة/i);
      assert.match(s, /Al Salamah, north Jeddah/);
      assert.match(s, /حي السلامة شمال جدة/);
    }
  });
}
