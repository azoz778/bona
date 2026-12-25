/**
 * The new look's Listings, one listing's page and the photo route by number (docs/superpowers/specs/2026-12-24-dashboard-daybook-design.md).
 * The homes are the public site's own; the clients are invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDay, OWNER, STAFF, HOME, JPEG } from './helpers/day-harness.mjs';

const SITE = 'https://bona.example.test';
const abs = (u) => new URL(u, SITE).href;
/** A JPEG whose last byte says which address it came from. */
const seen = new Map();
const photoOf = (url) => { if (!seen.has(url)) seen.set(url, seen.size + 1); return Buffer.concat([JPEG, Buffer.from([seen.get(url)])]); };
/** A short word, never the bytes: node's diff of two unequal buffers (a photo and a 404 page) takes gigabytes. */
const which = async (res) => { const b = Buffer.from(await res.arrayBuffer()); return `${res.status} photo ${res.status === 200 ? b.at(-1) : 'none'}`; };
const photo = (url) => `200 photo ${seen.get(url)}`;
const ownWith = (h, test) => h.inventory.all().find((l) => l.images.length > 1 && test(l.images));

/* ---------------- photos by number ---------------- */

test('a photo is asked for by its number, and only the photos of that listing come out', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const all = h.inventory.all();
  // One of each sort: photos of our own, on the storage host, and land. The route itself answers 240 requests a minute.
  const some = [all.find((l) => l.images[0].src.startsWith('/') && l.images[0].thumb), all.find((l) => l.images[0].src.startsWith('https://')), all.find((l) => !l.images[0].thumb)];
  for (const home of some) {
    const own = new Set(home.images.flatMap((i) => [i.src, i.thumb]).filter(Boolean).map((u) => abs(u).replace('/pictures/', '/').replace(/(-thumb|-800|-1200)?\.[a-z]+$/i, '')));
    for (let n = 1; n <= home.images.length; n += 1) {
      const before = h.fetched.length;
      const res = await h.get(`/dashboard/day/photo/${home.id}/${n}`, owner);
      assert.equal(res.status, 200, `${home.id} ${n}`);
      const image = home.images[n - 1];
      if (image.thumb) assert.equal(h.fetched[before], abs(image.thumb));
      for (const url of h.fetched.slice(before)) assert.ok(own.has(url.replace('/pictures/', '/').replace(/(-thumb|-800|-1200)?\.[a-z]+$/i, '')), `${home.id}: ${url}`);
    }
    const before = h.fetched.length;
    for (const n of [0, home.images.length + 1, 99, '01', '-1', '1.5', '1e0', '100', 'x']) {
      for (const size of ['', '/large']) assert.equal((await h.get(`/dashboard/day/photo/${home.id}/${n}${size}`, owner)).status, 404, `${home.id}/${n}${size}`);
    }
    assert.equal(h.fetched.length, before, 'nothing is fetched for a number the listing does not have');
  }
}));

test('two photos of one home asked for at the same moment are two photos, and the first one keeps its short address', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const home = ownWith(h, (images) => images[0].thumb && images[1].thumb && images[0].thumb !== images[1].thumb);
  const at = `/dashboard/day/photo/${home.id}`;
  const [first, second, large, plain] = await Promise.all([`${at}/1`, `${at}/2`, `${at}/2/large`, at].map(async (p) => which(await h.get(p, owner))));
  assert.equal(first, photo(abs(home.images[0].thumb)));
  assert.equal(second, photo(abs(home.images[1].thumb)));
  assert.notEqual(first, second);
  assert.notEqual(second, large);
  assert.equal(plain, first);
}, { photo: (url) => new Response(photoOf(url), { status: 200 }) }));

test('a photo without a small copy (a satellite picture of land) takes the small one the site builds, never the full one first', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const land = h.inventory.all().find((l) => l.images[0]?.src.startsWith('/') && !l.images[0].thumb);
  assert.ok(land, 'the portfolio has one');
  const stem = land.images[0].src.replace(/\.[a-z]+$/i, '');
  assert.equal((await h.get(`/dashboard/day/photo/${land.id}`, owner)).status, 200);
  assert.deepEqual(h.fetched, [abs(`/pictures${stem}-800.webp`)]);
}));

test('a small copy that is gone: the original stands behind it', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const one = h.inventory.all().find((l) => l.images[0]?.thumb);
  assert.equal((await h.get(`/dashboard/day/photo/${one.id}`, owner)).status, 200);
  assert.deepEqual(h.fetched, [abs(one.images[0].thumb), abs(one.images[0].src)]);
}, { photo: (url) => (/thumb/.test(url) ? new Response('no', { status: 404 }) : new Response(JPEG, { status: 200 })) }));

test('the large photo is the middle size the site already has; the original only when that one is not there', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const own = ownWith(h, (i) => i[0].src.startsWith('/') && i[0].thumb);
  const stored = ownWith(h, (i) => i[0].src.startsWith('https://') && i[0].thumb);
  const stem = (u) => u.replace(/\.[a-z0-9]+$/i, '');
  assert.equal((await h.get(`/dashboard/day/photo/${own.id}/1/large`, owner)).status, 200);
  assert.deepEqual(h.fetched.splice(0), [abs(`/pictures${stem(own.images[0].src)}-1200.webp`), abs(own.images[0].src)]);
  assert.equal((await h.get(`/dashboard/day/photo/${stored.id}/1/large`, owner)).status, 200);
  assert.deepEqual(h.fetched.splice(0), [`${stem(stored.images[0].thumb)}-1200.webp`]);
}, { photo: (url) => (url.includes('/pictures/') ? new Response('no', { status: 404 }) : new Response(JPEG, { status: 200 })) }));

test('photos are for people who are signed in and may open the new look', () => withDay(async (h) => {
  assert.equal((await h.get(`/dashboard/day/photo/${HOME.id}/1`)).status, 302);
  assert.equal((await h.get(`/dashboard/day/photo/${HOME.id}/1`, await h.login(STAFF))).status, 404);
  assert.equal(h.fetched.length, 0);
}));

/* ---------------- the page Listings ---------------- */

const URL_ = '/dashboard/day/listings';
const page = async (h, p, cookie) => { const res = await h.get(p, cookie); return { status: res.status, html: await res.text(), location: res.headers.get('location') }; };
const cards = (html) => [...html.matchAll(/<li class="home" data-home="([^"]+)">([\s\S]*?)<\/li>/g)].map((m) => ({ id: m[1], html: m[2] }));
const ids = (html) => cards(html).map((c) => c.id);
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/** A made-up portfolio on top of a real home, for what the real one has no case of. */
const made = (...homes) => () => {
  const list = homes.map((o, i) => ({ ...structuredClone(HOME), id: `BONA-9${i}`, slug: `made-${i}`, ...o }));
  return { inventory: { all: () => list, exact: (id) => list.find((l) => l.id === id) ?? null } };
};

test('every home of the site is on the page, with its photo when it comes near, its public price and a link to its own page', () => withDay(async (h) => {
  const { status, html } = await page(h, URL_, await h.login(OWNER));
  assert.equal(status, 200);
  const all = h.inventory.all();
  assert.deepEqual(ids(html).sort(), all.map((l) => l.id).sort());
  for (const l of all) {
    const card = cards(html).find((c) => c.id === l.id).html;
    assert.ok(card.includes(`href="${URL_}/${l.id}"`), l.id);
    assert.match(card, /<img src="\/dashboard\/day\/photo\/[A-Za-z0-9-]+" [^>]*loading="lazy"/);
    if (l.price.onRequest) { assert.match(text(card), /Price on request/); assert.doesNotMatch(text(card), /(SAR|€|AED) ?\d/); } else assert.ok(text(card).includes(new Intl.NumberFormat('en-US').format(l.price.amount)), l.id);
  }
  assert.ok(html.includes('href="/dashboard/listings?look=old"'), 'every number and licence as a table stays one tap away');
  assert.doesNotMatch(html, /https:\/\/tk-storage/, 'photos come from our own address only');
}));

test('a price that is on request shows no number anywhere, whatever number stands beside it', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  h.client('C1', { listing_id: 'BONA-90' });
  for (const p of [URL_, `${URL_}/BONA-90`, `${URL_}?sort=price_up`, '/dashboard/day/search?q=BONA-90']) {
    const { html } = await page(h, p, owner);
    assert.match(html, /Price on request/, p);
    assert.doesNotMatch(html, /77[, ]?777[, ]?777|77\.8/, p);
  }
  assert.deepEqual(ids((await page(h, `${URL_}?price=0-2`, owner)).html), [], 'and it is in no price range');
  assert.deepEqual(ids((await page(h, `${URL_}?price=ask`, owner)).html), ['BONA-90']);
}, { extra: made({ price: { amount: 77777777, currency: 'SAR', from: false, period: null, onRequest: true } }) }));

test('the filters: kind, district in every spelling, price, sort of sale, state; together, and an unknown word filters nothing', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const seen_ = async (q) => ids((await page(h, `${URL_}?${q}`, owner)).html);
  assert.deepEqual(await seen_('kind=land'), ['BONA-92']);
  assert.deepEqual((await seen_('d=shati')).sort(), ['BONA-90', 'BONA-91', 'BONA-92']);
  assert.deepEqual(await seen_('d=shati&kind=house&price=2-5'), ['BONA-91']);
  assert.deepEqual(await seen_('sale=off-plan'), ['BONA-93']);
  assert.deepEqual(await seen_('state=sold'), ['BONA-93']);
  assert.deepEqual((await seen_('kind=castle&price=9-1&d=%3Cb%3E&state=x&sale=x&sort=x')).length, 4);
  assert.deepEqual(await seen_('sort=price_up'), ['BONA-90', 'BONA-91', 'BONA-93', 'BONA-92']);
  assert.deepEqual(await seen_('sort=price_down'), ['BONA-93', 'BONA-91', 'BONA-90', 'BONA-92'], 'a price nobody may see is last both ways');
  const { html } = await page(h, `${URL_}?d=shati&kind=house`, owner);
  assert.match(html, /<option value="shati" selected>Al Shati · 3<\/option>/);
  assert.match(html, /Clear/);
  assert.match(text((await page(h, `${URL_}?kind=land&price=0-2`, owner)).html), /No home matches/);
}, { extra: made(
  { kind: 'apartment', location: { ...HOME.location, district: { en: 'Al Shati', ar: 'الشاطئ' } }, price: { amount: 1e6, currency: 'SAR' } },
  { kind: 'house', location: { ...HOME.location, district: { en: 'Al-Shati District', ar: 'حي الشاطئ' } }, price: { amount: 3e6, currency: 'SAR' } },
  { kind: 'land', location: { ...HOME.location, district: { en: 'Al Shati, Corniche', ar: 'الشاطئ، الكورنيش' } }, price: { amount: 9e7, currency: 'SAR', onRequest: true } },
  { kind: 'house', category: 'off-plan', status: 'sold', location: { ...HOME.location, district: { en: 'Al Rawdah', ar: 'الروضة' } }, price: { amount: 6e6, currency: 'SAR' } },
) }));

test('the clients who ask: as many as this person may see, who waits is said, and most asked comes first', () => withDay(async (h) => {
  h.team.setSetting('dashboard_look', 'new');
  h.client('C1', { listing_id: HOME.id, messages: [['in', 120, 'Is it free?']] });
  h.client('C2', { listing_id: HOME.id, inbox_state: 'out', name: 'Hidden Person' });
  h.client('C3', { listing_id: HOME.id, inbox_state: null, name: 'Hidden Two', first_reply_ts: 1 });
  const line = async (cookie) => { const c = cards((await page(h, URL_, cookie)).html); assert.equal(c[0].id, HOME.id); return text(c[0].html); };
  assert.match(await line(await h.login(OWNER)), /3 clients · 1 waiting/);
  const staff = await h.login(STAFF);
  assert.match(await line(staff), /1 client · 1 waiting/);
  const { html } = await page(h, `${URL_}/${HOME.id}`, staff);
  assert.match(html, /Client C1/);
  assert.doesNotMatch(html, /Hidden|C2|C3/);
  assert.match(text(html), /Clients who ask 1 /);
  assert.deepEqual(ids((await page(h, `${URL_}?state=asked`, staff)).html), [HOME.id]);
}));

/* ---------------- one home ---------------- */

test('one home: every photo by its number, facts, the licence, what the website counted, and the public page', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const { status, html } = await page(h, `${URL_}/BONA-90`, owner);
  assert.equal(status, 200);
  const large = [...html.matchAll(/<img src="(\/dashboard\/day\/photo\/BONA-90\/\d+\/large)"[^>]*>/g)];
  assert.equal(large.length, HOME.images.length);
  large.forEach((m, i) => { assert.equal(m[1], `/dashboard/day/photo/BONA-90/${i + 1}/large`); if (i) assert.match(m[0], /loading="lazy"/); });
  const words = text(html);
  assert.match(words, /Ad licence 7100000001/);
  assert.match(words, /ends 10 January/i);
  assert.match(words, /Wafi number missing/);
  assert.ok(html.includes('href="https://bona.example.test/properties/made-0/"'));
  assert.ok(html.includes('href="https://files.example.test/a.pdf"'));
  assert.doesNotMatch(html, /<i>bad<\/i>/, 'a title is text');
  assert.match(html, /&lt;i&gt;bad&lt;\/i&gt;/);
  assert.match(words, /Nobody has asked about this home yet/);
  for (const p of [`${URL_}/BONA-99999`, `${URL_}/%3Cb%3E`]) assert.equal((await page(h, p, owner)).status, 404, p);
}, { extra: made({ title: { en: 'House <i>bad</i>', ar: 'بيت' }, category: 'off-plan', brochureUrl: 'https://files.example.test/a.pdf', licence: { adNumber: '7100000001', adExpiry: '2027-01-10', wafiNumber: null } }) }));

test('its clients: who waits stands first, with the ways to reach them; an address that is not https is no link', () => withDay(async (h) => {
  h.client('C1', { listing_id: 'BONA-90', name: 'Quiet <b>One</b>', stage: 'viewing', first_reply_ts: 1 });
  h.client('C2', { listing_id: 'BONA-90', name: 'Waiting One', messages: [['in', 90, 'Can I see it <today>?']] });
  h.client('C3', { listing_id: 'BONA-91', name: 'Other Home' });
  const { html } = await page(h, `${URL_}/BONA-90`, await h.login(OWNER));
  assert.ok(html.indexOf('Waiting One') < html.indexOf('Quiet &lt;b&gt;One'), 'who waits is first');
  assert.match(html, /Can I see it &lt;today&gt;\?/);
  assert.doesNotMatch(html, /Other Home|javascript:/);
  assert.match(html, /href="\/dashboard\/day\/inbox\/C2"/);
  assert.match(html, /href="tel:\+966500000102"/);
}, { extra: made({ virtualTourUrl: 'javascript:alert(1)' }, {}) }));

test('a chat that does not open for this person is no link: a colleague’s own number goes to WhatsApp', () => withDay(async (h) => {
  h.client('C1', { listing_id: 'BONA-90', name: 'Real Client', messages: [['in', 90, 'Hello']] });
  h.client('C2', { listing_id: 'BONA-90', name: 'A Colleague', phone_e164: STAFF, messages: [['in', 80, 'Test']] });
  const owner = await h.login(OWNER);
  const { html } = await page(h, `${URL_}/BONA-90`, owner);
  assert.match(html, /A Colleague/, 'the owner sees every lead, as today');
  assert.match(html, /href="\/dashboard\/day\/inbox\/C1"/);
  assert.doesNotMatch(html, /href="\/dashboard\/day\/inbox\/C2"/);
  assert.match(html, new RegExp(`href="https://wa\\.me/${STAFF}`));
  const found = await (await h.get('/dashboard/day/search?q=colleague', owner)).text();
  assert.match(found, /A Colleague/);
  assert.doesNotMatch(found, /href="\/dashboard\/day\/inbox\/C2"/);
}, { extra: made({}, {}) }));

test('the chats of this person cannot be read: the home and the search still open, without a link to a chat', () => withDay(async (h) => {
  h.client('C1', { listing_id: 'BONA-90', name: 'Real Client', messages: [['in', 90, 'Hello']] });
  const owner = await h.login(OWNER);
  h.inbox.listInbox = () => { throw new Error('broken'); };
  for (const p of [`${URL_}/BONA-90`, '/dashboard/day/search?q=real']) {
    const { status, html } = await page(h, p, owner);
    assert.equal(status, 200, p);
    assert.match(html, /Real Client/, p);
    assert.doesNotMatch(html, /href="\/dashboard\/day\/inbox\/C1"/, p);
  }
}, { extra: made({}, {}) }));

test('more clients than the page shows: the link to all of them gives no number, because that list also looks into the notes', () => withDay(async (h) => {
  for (let i = 0; i < 41; i += 1) h.client(`C${i}`, { listing_id: 'BONA-90', phone_e164: `9665100000${String(10 + i)}`, first_reply_ts: 1 });
  const { html } = await page(h, `${URL_}/BONA-90`, await h.login(OWNER));
  assert.match(text(html), /Clients who ask 41 /);
  assert.match(html, /<a href="\/dashboard\/day\/pipeline\?list=1&amp;q=BONA-90">See them all in Pipeline<\/a>/);
}, { extra: made({}, {}) }));

test('Arabic: the words, the price and the district of the page are Arabic, and the public page is the Arabic one', () => withDay(async (h) => {
  const owner = `${await h.login(OWNER)}; bona_lang=ar`;
  const list = await page(h, URL_, owner);
  assert.match(list.html, /<html lang="ar" dir="rtl"/);
  assert.match(text(list.html), /شقق/);
  const one = await page(h, `${URL_}/${HOME.id}`, owner);
  assert.ok(one.html.includes(`https://bona.example.test/ar/properties/${HOME.slug}/`));
  assert.match(text(one.html), /العملاء المهتمون/);
}));

test('the old address leads here once the look is new, and the old table stays for who asks for it', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  assert.equal((await h.get('/dashboard/listings', owner)).status, 200, 'while it is old');
  h.team.setSetting('dashboard_look', 'new');
  const moved = await page(h, '/dashboard/listings', owner);
  assert.deepEqual([moved.status, moved.location], [302, URL_]);
  assert.equal((await h.get('/dashboard/listings?look=old', owner)).status, 200);
}));
