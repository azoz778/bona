/**
 * One search for clients, chats and homes (docs/superpowers/specs/2026-12-24-dashboard-daybook-design.md): how words are compared
 * (lib/fold.mjs), the clients (db.mjs), the words of the chats (inbox/store.mjs) and the page. Invented people only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fold, foldMap, wordsOf, phoneForms } from '../lib/fold.mjs';
import { openDb } from '../lib/db.mjs';
import { createInboxStore } from '../lib/inbox/store.mjs';
import { homeMatches } from '../lib/dashboard/day/pages/listings.mjs';
import { snippet } from '../lib/dashboard/day/pages/search.mjs';
import { withDay, partOf, OWNER, STAFF, HOME } from './helpers/day-harness.mjs';

/* ---------------- how words are compared ---------------- */

test('fold: capitals, both spellings of an Arabic letter, marks over letters and Arabic digits are the same word', () => {
  assert.equal(fold('Al SHATI'), 'al shati');
  assert.equal(fold('أحمد'), fold('احمد'));
  assert.equal(fold('إبراهيم آل'), fold('ابراهيم ال'));
  assert.equal(fold('فاطمة'), fold('فاطمه'));
  assert.equal(fold('يحيى'), fold('يحيي'));
  assert.equal(fold('مُحَمَّد'), fold('محمد'));
  assert.equal(fold('محـــمد'), fold('محمد'));
  assert.equal(fold('مؤيد رائد'), fold('مويد رايد'));
  assert.equal(fold('٠٥٠١٢'), '05012');
  assert.equal(fold(null), '');
});

test('foldMap says where each folded letter stood, so the found words can be marked in the text as it was written', () => {
  const text = 'السلام مُحَمَّد، Villa';
  const { folded, at } = foldMap(text);
  assert.equal(folded, fold(text));
  const i = folded.indexOf('محمد');
  assert.equal(text.slice(at[i], at[i + 4]), 'مُحَمَّد');
  assert.equal(at.length, folded.length + 1);
  assert.equal(text.slice(at[folded.indexOf('villa')], at[folded.length]), 'Villa');
});

test('wordsOf: the words of a search, folded, each once, no more than eight', () => {
  assert.deepEqual(wordsOf('  Layan   layan  BASHIR '), ['layan', 'bashir']);
  assert.deepEqual(wordsOf(' '), []);
  assert.equal(wordsOf('a b c d e f g h i j').length, 8);
});

test('phoneForms: a mobile number typed in any form is the number as it is stored', () => {
  for (const typed of ['0501234567', '501234567', '+966501234567', '00966 50 123 4567', '966 50 123 4567', '+966 (0)50-123-4567', '9660501234567', '٠٥٠١٢٣٤٥٦٧', '050 123 4567', '\u200e+966 50 123 4567']) {
    assert.ok(phoneForms(typed).some((f) => '966501234567'.includes(f) && f.length >= 9), `${typed}: ${phoneForms(typed)}`);
  }
  assert.ok(phoneForms('0044 7911 123456').includes('447911123456'));
  assert.deepEqual(phoneForms('villa 3'), []);
  assert.deepEqual(phoneForms('12'), [], 'two digits are no number');
});

/* ---------------- clients ---------------- */

function people() {
  const s = openDb(':memory:');
  const add = (lead_id, o) => s.insertLead({ lead_id, created: Number(lead_id.slice(1)), updated: 1, stage: 'new', stage_ts: 1, ...o });
  add('L1', { phone_e164: '966501234567', name: 'أحمد القحطاني', district: 'الشاطئ' });
  add('L2', { phone_e164: '966509999999', name: 'Layan Ahmed Bashir', notes: 'wants 100% finance' });
  add('L3', { phone_e164: '447911123456', name: 'Omar', listing_id: 'BONA-014', interest: 'Villa_north' });
  return s;
}
const found = (s, q) => s.listLeads({ q }).map((l) => l.lead_id);

test('clients are found by a number in any form, by both spellings, and by first and last name', () => {
  const s = people();
  for (const q of ['0501234567', '+966 50 123 4567', '٠٥٠١٢٣٤٥٦٧', '1234567']) assert.deepEqual(found(s, q), ['L1'], q);
  assert.deepEqual(found(s, '00447911123456'), ['L3']);
  for (const q of ['احمد', 'أحمد', 'القحطانى', 'الشاطي']) assert.deepEqual(found(s, q), ['L1'], q);
  for (const q of ['layan bashir', 'Bashir Layan', 'LAYAN  AHMED']) assert.deepEqual(found(s, q), ['L2'], q);
  assert.deepEqual(found(s, 'bona-014'), ['L3']);
  assert.deepEqual(found(s, 'l3'), ['L3']);
  assert.deepEqual(found(s, 'layan omar'), []);
  s.close();
});

test('a name together with a number in groups, and a number with any kind of dash', () => {
  const s = people();
  for (const q of ['أحمد 050 123 4567', '050 123 احمد', '050\u2011123\u20134567']) assert.deepEqual(found(s, q), ['L1'], q);
  assert.deepEqual(found(s, 'layan 050 123 4567'), [], 'the number of another client');
  s.close();
});

test('the end of a snippet does not cut an emoji in two', () => {
  for (let pad = 100; pad < 135; pad += 1) assert.doesNotMatch(snippet(`villa ${'x'.repeat(pad)}😀😀😀 and more words after it`, ['villa']), /[\ud800-\udbff](?![\udc00-\udfff])/, String(pad));
});

test('% and _ are letters like any other, and a count is the count of the list', () => {
  const s = people();
  assert.deepEqual(found(s, '100%'), ['L2']);
  assert.deepEqual(found(s, 'villa_n'), ['L3']);
  assert.deepEqual(found(s, '%'), ['L2']);
  assert.deepEqual(found(s, '_ayan'), []);
  for (const q of ['0501234567', 'احمد', 'bashir layan', '%', '   ']) assert.equal(s.countLeads({ q }), found(s, q).length, q);
  assert.equal(found(s, '   ').length, 3, 'only spaces: no filter');
  s.close();
});

test('a record id is found by the whole search only: its digits do not make every client a hit', () => {
  const s = openDb(':memory:');
  for (const i of [1, 2, 3, 24]) s.insertLead({ lead_id: `LEAD-20261224-${i}`, created: i, updated: 1, stage: 'new', stage_ts: 1, phone_e164: `96650000100${i}`, name: `Villa ${i}`, listing_id: 'BONA-014' });
  assert.deepEqual(found(s, 'villa 2'), ['LEAD-20261224-24', 'LEAD-20261224-2']);
  assert.deepEqual(found(s, 'villa 4'), ['LEAD-20261224-24']);
  assert.deepEqual(found(s, 'lead-20261224-3'), ['LEAD-20261224-3']);
  assert.equal(found(s, ' bona-014 ').length, 4);
  s.close();
});

test('a home: a short word is looked for in its name and place, not in its number; "014" finds the number', () => {
  const home = (id, en) => ({ id, slug: `${id.toLowerCase()}-x`, title: { en, ar: '' }, location: { district: { en: 'Al Rawdah', ar: 'الروضة' }, city: 'Jeddah' }, type: 'villa', category: 'buy' });
  const all = [home('BONA-005', 'NOBAL 7'), home('BONA-014', 'NOBAL 5'), home('BONA-055', 'Kayan')];
  const hits = (q) => all.filter((l) => homeMatches(l, wordsOf(q))).map((l) => l.id);
  assert.deepEqual(hits('nobal 5'), ['BONA-014']);
  assert.deepEqual(hits('014'), ['BONA-014']);
  assert.deepEqual(hits('bona-055'), ['BONA-055']);
  assert.deepEqual(hits('الروضه nobal'), ['BONA-005', 'BONA-014']);
});

/* ---------------- the words of the chats ---------------- */

function chats(n = 3, each = 4) {
  const s = openDb(':memory:');
  const inbox = createInboxStore(s, { now: () => 1e6 });
  const put = s.db.prepare("INSERT INTO wa_messages (key_id, lead_id, jid, direction, sender_kind, text, ts) VALUES (?,?,?,?,?,?,?)");
  for (let i = 1; i <= n; i += 1) {
    s.insertLead({ lead_id: `L${i}`, created: i, updated: 1, phone_e164: `96650000${String(1000 + i)}`, wa_jid: `96650000${1000 + i}@s.whatsapp.net`, inbox_state: 'in', stage: 'new', stage_ts: 1 });
    for (let k = 0; k < each; k += 1) put.run(`L${i}-${k}`, `L${i}`, 'x', k % 2 ? 'out' : 'in', k % 2 ? 'staff' : 'client', `رسالة ${k} من العميل ${i}`, i * 1000 + k);
  }
  return { s, inbox, put };
}

test('words of a chat: the newest message that has them all, one line per chat, in the order the chats are given', () => {
  const { s, inbox, put } = chats();
  put.run('a', 'L1', 'x', 'in', 'client', 'أريد فيلا في الشاطئ', 5000);
  put.run('b', 'L1', 'x', 'out', 'staff', 'الشاطئ: فيلا جديدة', 6000);
  put.run('c', 'L3', 'x', 'in', 'client', 'فيلا، الشاطي', 7000);
  put.run('d', 'L2', 'x', 'in', 'client', null, 8000);
  const out = inbox.searchMessages({ leadIds: ['L3', 'L2', 'L1'], words: wordsOf('الشاطئ فيلا') });
  assert.deepEqual(out.rows.map((r) => [r.lead_id, r.ts, r.direction]), [['L3', 7000, 'in'], ['L1', 6000, 'out']]);
  assert.equal(out.more, false);
  assert.equal(out.cut, false);
  assert.deepEqual(inbox.searchMessages({ leadIds: ['L2'], words: wordsOf('فيلا') }).rows, [], 'only the chats it was given');
  assert.deepEqual(inbox.searchMessages({ leadIds: ['L1'], words: [] }).rows, []);
  s.close();
});

test('words of a chat: it stops at the asked number of chats, and at its budget of messages, and says so', () => {
  const { s, inbox } = chats(30, 10);
  const leadIds = Array.from({ length: 30 }, (_, i) => `L${i + 1}`);
  const some = inbox.searchMessages({ leadIds, words: ['العميل'], limit: 5 });
  assert.equal(some.rows.length, 5);
  assert.equal(some.more, true);
  const none = inbox.searchMessages({ leadIds, words: ['nothing'], budget: 100 });
  assert.deepEqual([none.rows.length, none.cut, none.read], [0, true, 100]);
  assert.equal(inbox.searchMessages({ leadIds, words: ['nothing'] }).cut, false);
  assert.equal(inbox.searchMessages({ leadIds, words: ['العميل'], limit: 30 }).more, false, 'exactly as many as fit: no more');
  assert.equal(inbox.searchMessages({ leadIds: [...leadIds].reverse(), words: ['30'], limit: 1 }).more, false, 'the others do not hold the word');
  assert.deepEqual([95, 100].map((budget) => inbox.searchMessages({ leadIds: leadIds.slice(0, 10), words: ['nothing'], budget }).cut), [true, false], 'the last chat read in part');
  s.close();
});

/* ---------------- the page ---------------- */

const URL_ = '/dashboard/day/search';
const ask = (h, q, cookie) => h.get(`${URL_}?${new URLSearchParams({ q })}`, cookie).then((r) => r.text());
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('one search: clients, words of their chats and homes, each with its way in', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  h.client('C1', { name: 'Layan Bashir', phone_e164: '966501234567', messages: [['in', 50, 'Hello'], ['in', 40, 'Is the marble kitchen new?']] });
  h.client('C2', { name: 'Omar', messages: [['out', 30, 'The marble is new <b>']] });
  const byName = await ask(h, 'bashir', owner);
  assert.match(partOf(byName, 'clients'), /href="\/dashboard\/(leads|day\/clients)\/C1"/);
  assert.equal(partOf(byName, 'chats'), '', 'a group without a hit is not there');
  assert.match(partOf(await ask(h, '050 123 4567', owner), 'clients'), /Layan Bashir/);
  const words = partOf(await ask(h, 'MARBLE new', owner), 'chats');
  assert.match(words, /href="\/dashboard\/day\/inbox\/C1"/);
  assert.match(words, /<mark>marble<\/mark> kitchen <mark>new<\/mark>\?/);
  assert.match(words, /Bona: The <mark>marble<\/mark> is <mark>new<\/mark> &lt;b&gt;/);
  const homes = partOf(await ask(h, HOME.id.toLowerCase(), owner), 'homes');
  assert.match(homes, new RegExp(`data-home="${HOME.id}"`));
  const page = await ask(h, 'marble', owner);
  assert.match(page, /<input [^>]*name="q" value="marble"/);
  assert.match(text(partOf(page, 'found')), /2 found/);
}));

test('nothing typed, one letter, and nothing found each say what to do; what was typed is text', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  h.client('C1', { name: 'Layan' });
  for (const q of ['', '  ', 'l']) { const html = await ask(h, q, owner); assert.match(text(partOf(html, 'live')), /A name, a mobile number/); assert.equal(partOf(html, 'clients'), ''); }
  const none = await ask(h, '"><script>x</script>', owner);
  assert.match(text(partOf(none, 'live')), /Nothing found/);
  assert.doesNotMatch(none, /<script>x/);
  assert.match(partOf(await ask(h, '%', owner), 'live'), /A name, a mobile number/);
}));

test('staff find their own clients and chats only: another chat gives no hit and no number', () => withDay(async (h) => {
  h.team.setSetting('dashboard_look', 'new');
  h.client('C1', { name: 'Marble Seen', phone_e164: '966501111111', messages: [['in', 20, 'codeword one']] });
  h.client('C2', { name: 'Marble Out', phone_e164: '966502222222', inbox_state: 'out', messages: [['in', 20, 'codeword two']] });
  h.client('C3', { name: 'Marble Unplaced', phone_e164: '966503333333', inbox_state: null, messages: [['in', 20, 'codeword three']] });
  const [owner, staff] = [await h.login(OWNER), await h.login(STAFF)];
  const seen = await ask(h, 'marble', staff);
  assert.match(seen, /Marble Seen/);
  assert.doesNotMatch(seen, /Marble Out|Marble Unplaced|C2|C3/);
  assert.match(text(partOf(seen, 'found')), /1 found/);
  assert.match(text(partOf(await ask(h, 'marble', owner), 'found')), /3 found/);
  for (const q of ['0502222222', 'marble out', 'codeword two', 'codeword three']) assert.match(text(partOf(await ask(h, q, staff), 'live')), /Nothing found/, q);
  assert.match(text(partOf(await ask(h, 'codeword', staff), 'found')), /1 found/);
  assert.equal([...partOf(await ask(h, 'codeword', owner), 'chats').matchAll(/<li/g)].length, 1, 'the chats of the Inbox, for an owner too');
}));

test('many hits: the first of each group, the whole number, and the way to the rest', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  for (let i = 0; i < 30; i += 1) h.client(`M${i}`, { name: `Marble ${i}`, messages: [['in', i + 1, 'granite floor']] });
  const page = await ask(h, 'marble', owner);
  assert.equal([...partOf(page, 'clients').matchAll(/<li/g)].length, 8);
  assert.match(page, /href="\/dashboard\/day\/pipeline\?list=1&amp;q=marble">All 30 clients</);
  assert.match(text(partOf(page, 'found')), /30 found/);
  const chatsPart = partOf(await ask(h, 'granite', owner), 'chats');
  assert.equal([...chatsPart.matchAll(/<li/g)].length, 20);
  assert.match(text(chatsPart), /Only the 20 newest chats are shown/);
  assert.match(await ask(h, 'jeddah', owner), /href="\/dashboard\/day\/listings\?q=jeddah">All \d+ homes</);
}));

test('nothing of a search goes into a log, also when a part of it breaks', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  h.client('C1', { name: 'Zanzibar', messages: [['in', 5, 'zanzibar']] });
  await ask(h, 'zanzibar', owner);
  h.inbox.searchMessages = () => { throw new Error('broken'); };
  const page = await ask(h, 'zanzibar', owner);
  assert.match(partOf(page, 'clients'), /Zanzibar/, 'the other groups stay');
  assert.match(text(partOf(page, 'chats')), /did not load/);
  assert.ok(h.logs.some((l) => l.evt === 'dash.section_failed'));
  assert.doesNotMatch(JSON.stringify(h.logs).toLowerCase(), /zanzibar/);
}));

test('the box of the top bar leads here with its words, in both languages', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const en = await (await h.get('/dashboard/day', owner)).text();
  assert.match(en, /<form class="search" role="search" method="get" action="\/dashboard\/day\/search">/);
  assert.match(en, /placeholder="Search clients, chats, homes"/);
  const ar = await ask(h, 'zz', `${owner}; bona_lang=ar`);
  assert.match(ar, /<html lang="ar" dir="rtl"/);
  assert.match(text(partOf(ar, 'live')), /لا توجد نتائج/);
}));
