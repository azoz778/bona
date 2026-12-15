/**
 * Bona Reach PR 1: lib/reach/need.mjs, the need of an old TK enquiry: cached per phone and input hash, capped per run
 * (newest first), the name and every phone taken out before the model sees the text, null on any failure. The brain
 * is the fake one (lib/brain/fake.mjs); the numbers are the 9665000001xx test range.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.mjs';
import { createFakeBrain } from '../lib/brain/fake.mjs';
import { createHash } from 'node:crypto';
import { createNeeds, enquiryText, sourceHash, sellerBelieved, NEED_PER_RUN } from '../lib/reach/need.mjs';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 12, 6, 0, 0);
const NEED = { intent: 'buy', kinds: ['house'], districts: ['Al Shati'], city: 'Jeddah', budgetMin: null, budgetMax: 3_500_000, bedsMin: 4, summary_en: 'Villa in Al Shati', summary_ar: 'فيلا في الشاطئ' };

function cand(i, o = {}) {
  return {
    phone: `9665000001${String(i).padStart(2, '0')}`, tkId: `tk-${i}`, firstName: 'Mariam', language: 'ar',
    leadCreatedTs: NOW - 300 * DAY, lastInboundTs: NOW - (60 + i) * DAY,
    interest: 'Mariam wants a villa', budget: '3.5m', location: 'Al Shati',
    interests: [{ intent: 'buy', type: 'villa', location: 'Al Shati', budget: '3.5m', bedrooms: '4', size: '', requirements: 'call mariam on 0500000177', at: NOW - 90 * DAY }],
    memory: 'MARIAM asked about villas; her husband +966 50 000 0178 will decide. Email mariam@example.com',
    ...o,
  };
}

function harness({ reachNeed = [], perRun, configured } = {}) {
  const store = openDb(':memory:');
  const brain = createFakeBrain({ reachNeed, configured });
  const needs = createNeeds({ store, brain, perRun, now: () => NOW });
  return { store, brain, needs, rows: () => store.db.prepare('SELECT tk_key, src_hash, need FROM reach_needs ORDER BY tk_key').all() };
}

test('the text the model reads has no name and no phone, email or id, and keeps what the need is made of', () => {
  const text = enquiryText(cand(1));
  assert.doesNotMatch(text, /mariam/i, 'the first name is taken out wherever it appears, in any case');
  assert.doesNotMatch(text, /0500000177|966 50 000 0178|mariam@example\.com|9665000001/);
  assert.match(text, /\[name\]/);
  assert.match(text, /\[phone\]/);
  for (const kept of ['villa', '3.5m', 'Al Shati', '4', '2026-09-13']) assert.ok(text.includes(kept), kept);
  // A short or missing first name never eats parts of other words.
  assert.match(enquiryText(cand(2, { firstName: 'Al', interest: 'villa in Al Shati' })), /Al Shati/);
  assert.match(enquiryText(cand(3, { firstName: null })), /villa/);
  assert.equal(enquiryText(cand(4, { interest: '', budget: '', location: '', interests: [], memory: '' })), '', 'nothing to read');
});

test('a cache miss makes one call and stores the need; the same input again is a hit with no call', async () => {
  const h = harness({ reachNeed: [{ need: NEED }] });
  assert.deepEqual(await h.needs.needFor(cand(1)), NEED);
  assert.equal(h.brain.reachNeedCalls.length, 1);
  assert.equal(h.brain.reachNeedCalls[0].key, '966500000101');
  assert.equal(h.brain.reachNeedCalls[0].text, enquiryText(cand(1)));
  assert.deepEqual(h.rows().map((r) => [r.tk_key, r.src_hash, JSON.parse(r.need)]), [['966500000101', sourceHash(enquiryText(cand(1))), NEED]]);
  assert.deepEqual(await h.needs.needFor(cand(1)), NEED);
  assert.equal(h.brain.reachNeedCalls.length, 1, 'a hit: no second call');
});

test('a changed enquiry is a miss: one new call, and the row is replaced', async () => {
  const other = { ...NEED, intent: 'invest', kinds: ['apartment'] };
  const h = harness({ reachNeed: [{ need: NEED }, { need: other }] });
  await h.needs.needFor(cand(1));
  assert.deepEqual(await h.needs.needFor(cand(1, { budget: '5m' })), other);
  assert.equal(h.brain.reachNeedCalls.length, 2);
  assert.equal(h.rows().length, 1);
  assert.equal(h.rows()[0].src_hash, sourceHash(enquiryText(cand(1, { budget: '5m' }))));
});

test('null on any failure, never cached, never thrown; an empty enquiry makes no call', async () => {
  for (const answer of [{ error: 'bad_response' }, { error: 'down' }, { error: 'off' }, () => { throw new Error('boom'); }, { need: null }, { nope: 1 }]) {
    const h = harness({ reachNeed: [answer] });
    assert.equal(await h.needs.needFor(cand(1)), null, JSON.stringify(answer));
    assert.deepEqual(h.rows(), []);
  }
  const h = harness();
  assert.equal(await h.needs.needFor(cand(4, { interest: '', budget: '', location: '', interests: [], memory: '' })), null);
  assert.equal(h.brain.reachNeedCalls.length, 0);
  assert.equal(await harness({ configured: false }).needs.needFor(cand(1)), null);
});

test('needsFor: newest contact first, at most perRun new calls a run, hits never counted; the cap defaults to 200', async () => {
  assert.equal(NEED_PER_RUN, 200);
  const h = harness({ perRun: 2, reachNeed: [{ need: NEED }, { need: NEED }, { need: NEED }, { need: NEED }] });
  const list = [cand(5), cand(1), cand(3), cand(2), cand(4)]; // lastInboundTs: 1 is the newest, 5 the oldest
  let out = await h.needs.needsFor(list);
  assert.deepEqual(h.brain.reachNeedCalls.map((c) => c.key), ['966500000101', '966500000102'], 'the two newest');
  assert.deepEqual([...out.entries()].filter(([, n]) => n).map(([p]) => p), ['966500000101', '966500000102']);
  assert.equal(out.get('966500000105'), null, 'over the cap: no need this run');
  assert.equal(out.size, 5);
  out = await h.needs.needsFor(list);
  assert.deepEqual(h.brain.reachNeedCalls.map((c) => c.key).slice(2), ['966500000103', '966500000104'], 'the next run: hits are free, the next two are read');
  assert.equal([...out.values()].filter(Boolean).length, 4);
});

test('needsFor stops calling once the brain is off, out of budget or down: the rest of the run is null, not a storm of calls', async () => {
  const h = harness({ reachNeed: [{ error: 'budget' }, { need: NEED }] });
  const out = await h.needs.needsFor([cand(1), cand(2), cand(3)]);
  assert.equal(h.brain.reachNeedCalls.length, 1);
  assert.deepEqual([...out.values()], [null, null, null]);
  // An unpriced model is a stop too (its own cause, not the spend stop): one refused call, not 3.
  const unpriced = harness({ reachNeed: [{ error: 'price' }, { need: NEED }] });
  await unpriced.needs.needsFor([cand(1), cand(2), cand(3)]);
  assert.equal(unpriced.brain.reachNeedCalls.length, 1);
  const bad = harness({ reachNeed: [{ error: 'bad_response' }, { need: NEED }] });
  const out2 = await bad.needs.needsFor([cand(1), cand(2)]);
  assert.equal(bad.brain.reachNeedCalls.length, 2, 'one bad answer is that enquiry\'s, not the brain\'s');
  assert.deepEqual([...out2.values()], [null, NEED]);
});

test('Codex r1 P0: a 7-8 digit number (a Gulf mobile, a callback without its 0) is masked as [phone] after minimise; a price ending in 000 and a date stay', () => {
  const memory = 'Qatar mobile 5555 1234, Bahrain 3344-5566, callback 5512345, office (12) 345-678; met 2026-11-29 and 29/11/2026';
  const text = enquiryText(cand(5, { memory, interests: [], budget: '1500000 or 15000000 or 2 950 000' }));
  for (const gone of ['5555 1234', '3344-5566', '5512345', '345-678', '55551234']) assert.ok(!text.includes(gone), gone);
  assert.equal((text.match(/\[phone\]/g) ?? []).length, 4);
  for (const kept of ['1500000', '15000000', '2 950 000', '2026-11-29', '29/11/2026']) assert.ok(text.includes(kept), kept);
  // Arabic-Indic digits are ASCII by then (minimise): the same rule; a 6-digit or a 9-digit run is not this rule's.
  assert.match(enquiryText(cand(6, { memory: 'جوال ٥٥٥٥١٢٣٤', interests: [] })), /جوال \[phone\]/);
  assert.match(enquiryText(cand(7, { memory: 'plot 123456, ref 123456789', interests: [] })), /plot 123456, ref 123456789/);
});

test('Claude r1 P3: a timeout ends the run too (not 200 slow calls); needsFor fills the run\'s counts when asked', async () => {
  const slow = harness({ reachNeed: [{ error: 'timeout' }, { need: NEED }] });
  const stats = {};
  const out = await slow.needs.needsFor([cand(1), cand(2)], stats);
  assert.equal(slow.brain.reachNeedCalls.length, 1);
  assert.deepEqual([...out.values()], [null, null]);
  assert.deepEqual(stats, { calls: 1, failed: 1, hits: 0, capped: 1, stopped: 'timeout' });
});

test('Codex r2 P0: in free text every standalone 7-8 digit run is a phone, even one ending in 000; only the budget fields keep a price', () => {
  const c = cand(8, {
    interest: 'villa, call me at 55551000', budget: '1500000', location: 'Obhur 33441000',
    memory: 'call me at 55551000; he said 15000000 is fine',
    interests: [{ intent: 'buy', type: 'villa 44551000', location: 'Al Shati', budget: '2 950 000', bedrooms: '4', size: '', requirements: 'ring 66771000', at: NOW - 90 * DAY }],
  });
  const text = enquiryText(c);
  for (const gone of ['55551000', '33441000', '15000000', '44551000', '66771000']) assert.ok(!text.includes(gone), gone);
  assert.match(text, /^Budget: 1500000$/m, 'the TK budget field keeps its price');
  assert.match(text, /budget 2 950 000/, 'a record\'s budget keeps its price');
  assert.match(text, /Notes \(newest first\): call me at \[phone\]; he said \[phone\] is fine/, 'a plain-digit price in free text is lost: accepted');
  // A 7-8 digit run in a budget field that does not end in 000 is still a phone.
  assert.match(enquiryText(cand(9, { budget: '55551234' })), /^Budget: \[phone\]$/m);
});

// 11 Dec dry run on real data: 5 of 5 needs read as `sell` were buyers. TK's tagger had tagged them `Sell` after a
// `Buy`/`Buying` record (the ad said "for sale"), at the advertised price, and the reader preferred the newest record.
const SELL = { ...NEED, intent: 'sell', kinds: ['house'], districts: [], budgetMax: 9_000_000, bedsMin: null, summary_en: 'Villa for sale, asking SAR 9M', summary_ar: 'فيلا للبيع' };
const tagged = (i, o = {}) => cand(i, { interest: '', budget: '', location: '', memory: '', interests: [], ...o });
const rec = (intent, o = {}) => ({ intent, type: 'villa', location: '', budget: '9000000', bedrooms: '', size: '', requirements: '', at: NOW - 160 * DAY, ...o });

test('dry run 11 Dec: a `sell` answer the record does not support is unknown (not contacted): buying tags, buying or searching words, no words for selling', async () => {
  const notBelieved = [
    // A buying tag anywhere (the observed pattern: Buying, then Sell at the ad's price).
    tagged(1, { interests: [rec('Sell', { type: 'apartment', budget: '1450000' }), rec('Buying', { type: 'شقة', bedrooms: '3', size: '200' })], memory: 'wants to sell' }),
    tagged(2, { interest: 'Buying', interests: [rec('Sell'), rec('Sell')], memory: 'wants to sell' }),
    tagged(3, { interests: [rec('Sell'), rec('BUY')], memory: 'يبي يبيعها' }),
    tagged(4, { interest: 'Off-Plan', interests: [rec('Sell')], memory: 'Owns a villa' }),
    // Buying or searching words in the notes (Codex r1: "buyer", doubled spaces, Arabic diacritics).
    tagged(5, { interests: [rec('Sell')], memory: '[name] is looking for a villa in Al Khalidiyah' }),
    tagged(6, { interests: [rec('Sell')], memory: 'Buyer interested in a villa advertised for sale' }),
    tagged(7, { interests: [rec('Sell')], memory: 'Is looking  for a villa' }),
    tagged(8, { interests: [rec('Sell')], memory: 'يَبْحَث عن فيلا' }),
    tagged(9, { interests: [rec('Sell')], memory: 'يرغب في شراء فيلا ويملك شقة' }),
    tagged(10, { interests: [rec('Sell')], memory: 'owns a flat, wants to buy a villa' }),
    // Claude r1 P2-3: `Sell` tags only (TK adds one every 35 min) and nothing that says selling.
    tagged(17, { interests: [rec('Sell'), rec('Sell'), rec('Sell'), rec('Sell'), rec('Sell')] }),
    tagged(18, { interests: [rec('Sell')], memory: 'يدور على فيلا في المرجان' }),
    tagged(19, { interests: [rec('Sell')], memory: 'استفسر عن الفيلا المعروضة للبيع' }),
    tagged(25, { interests: [rec('Sell')], memory: 'Asked about the 9M villa in Al Murjan' }),
    tagged(26, { interest: 'Selling', interests: [rec('Sell')] }),
    // Round 2 (Codex r2 P1, Claude r2 P2-A/B): a buyer's note that talks about the ad's owner, «for sale», negations,
    // attached Arabic forms, «يدور على», a partial word, a zero-width mark inside a word.
    ...[
      'Asked whether the owner of the villa would accept a lower price',
      'Does not own a property and does not want to sell',
      'يملك شقة ويدور على فيلا في المرجان',
      'يملك شقة ومهتم بشراء فيلا',
      'يملك شقة ويريد أن يشتريها بالتقسيط',
      'يبحث عن مشتريات عقارية جديدة',
      'pur\u200Bchase a villa, wants to sell his flat',
      'العميل يملك شقة ويرغب بشراء فيلا في المرجان',
      'مهتم بشراء الفيلا التي يبيعها المالك في المرجان',
      'يملك شقة وجاهز للشراء',
      'يملك شقة وسيشتري فيلا',
      'The customer asked if you have any villas for sale in Obhur.',
      'Ahmed asked if the owner is selling his villa below 9M',
      'Ahmed wants to let his wife see the villa first',
      'سأل العميل هل عندهم فلل للبيع',
      'المالك يبيعها بتسعة ملايين',
      'ويملك ميزانية ٩ مليون',
      'ما يبي يبيع الحين',
    ].map((memory, i) => tagged(40 + i, { interests: [rec('Sell'), rec('Sell'), rec('Sell')], memory })),
  ];
  for (const c of notBelieved) {
    assert.equal(sellerBelieved(c), false, c.phone);
    const h = harness({ reachNeed: [{ need: SELL }] });
    assert.deepEqual(await h.needs.needFor(c), { ...SELL, intent: 'unknown' }, c.phone);
    assert.equal(JSON.parse(h.rows()[0].need).intent, 'sell', 'the cache keeps the model\'s own answer');
    // A hit is judged the same way: no call, still unknown.
    assert.equal((await h.needs.needFor(c)).intent, 'unknown');
    assert.equal(h.brain.reachNeedCalls.length, 1);
  }
});

test('dry run 11 Dec: a real seller or landlord stays `sell` (words that say so; «ابيع» is not «ابي», «اشتريت» is not «اشتري»)', async () => {
  const sellers = [
    tagged(11, { interest: 'Selling', interests: [rec('Sell')], memory: 'Owns a villa in Obhur and wants to sell it' }),
    tagged(12, { interests: [rec('Sell')], memory: 'عنده فيلا في أبحر ويبغى يبيعها' }),
    tagged(13, { interests: [rec('Sell')], memory: 'أبيع شقتي في الروضة' }),
    // Claude r1 P2-1: TK tags a landlord `Rent` like a renter; a rent tag is no evidence either way.
    tagged(14, { interests: [rec('Rent')], memory: 'Has an apartment for rent in Al Rawdah' }),
    tagged(15, { interests: [rec('Renting'), rec('إيجار')], memory: 'يبي يؤجر شقته في الروضة' }),
    // Codex r1 P2 / Claude r1 P2-2: an owner's own search for a buyer or tenant, past purchases, a purchase offer.
    tagged(20, { interests: [rec('Sell')], memory: 'Owns a villa and is looking for a buyer' }),
    tagged(22, { interests: [rec('Sell')], memory: 'Has a flat to let and is looking for tenants' }),
    tagged(23, { interests: [rec('Sell')], memory: 'عنده شقة مؤجرة ويبحث عن مشتري' }),
    tagged(24, { interests: [rec('Sell')], memory: 'يدور على مستأجر لشقته' }),
    tagged(27, { interests: [rec('Sell')], memory: 'اشتريت الأرض قبل ٣ سنوات ويبغى يبيعها' }),
    tagged(28, { interests: [rec('Sell')], memory: 'Purchased the villa in 2015, wants to sell' }),
    tagged(29, { interests: [rec('Sell')], memory: 'جاه عرض شراء ويبي يبيعها' }),
    // Round 2: the formal Arabic of TK's notes, a search for a tenant with an adjective, the interest field.
    tagged(31, { interests: [rec('Sell')], memory: 'يرغب في بيع فيلته في أبحر' }),
    tagged(32, { interests: [rec('Sell')], memory: 'لديه شقة للإيجار في الروضة' }),
    tagged(33, { interests: [rec('Sell')], memory: 'Has a flat to let and is looking for a new tenant' }),
    tagged(34, { interests: [rec('Sell')], interest: 'Looking for a buyer for my villa' }),
    tagged(35, { interests: [rec('Sell')], memory: 'Landlord with two flats in Al Rawdah' }),
  ];
  for (const c of sellers) {
    assert.equal(sellerBelieved(c), true, c.phone);
    const h = harness({ reachNeed: [{ need: SELL }] });
    assert.deepEqual(await h.needs.needFor(c), SELL, c.phone);
  }
  // Only `sell` is ever changed: a buyer stays a buyer, a renter a renter.
  const h = harness({ reachNeed: [{ need: NEED }, { need: { ...NEED, intent: 'rent' } }] });
  assert.deepEqual(await h.needs.needFor(cand(16)), NEED);
  assert.equal((await h.needs.needFor(tagged(30, { interests: [rec('Sell')], memory: 'يبحث عن شقة للإيجار' }))).intent, 'rent');
});

test('the reader is v2: a need cached by v1 (the prompt that preferred the newest `Sell` tag) is read again', async () => {
  const c = cand(21);
  const h = harness({ reachNeed: [{ need: NEED }] });
  const v1 = createHash('sha256').update(`reach-need-v1\n${enquiryText(c)}`).digest('hex');
  h.store.db.prepare('INSERT INTO reach_needs (tk_key, src_hash, need, created) VALUES (?, ?, ?, ?)').run(c.phone, v1, JSON.stringify({ ...NEED, intent: 'sell' }), NOW);
  assert.deepEqual(await h.needs.needFor(c), NEED);
  assert.equal(h.brain.reachNeedCalls.length, 1, 'a v1 row is a miss');
  assert.equal(h.rows()[0].src_hash, sourceHash(enquiryText(c)));
});
