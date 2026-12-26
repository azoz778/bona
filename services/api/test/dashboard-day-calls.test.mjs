/** The new look's Calls (lib/dashboard/day/pages/calls.mjs) and one call (call.mjs). Invented people; the numbers are not in use. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDay, withCalls, partOf, OWNER, OTHER_OWNER, STAFF, NOW, DAY, HOME } from './helpers/day-harness.mjs';
import { open, until } from './helpers/day-page.mjs';
import { hrefOf, newFor } from '../lib/dashboard/day/pages.mjs';
import { REASON_CODES } from '../lib/dashboard/render-calls.mjs';
import { CALL_WORDS, reasonWords, durationWords } from '../lib/dashboard/day/call-words.mjs';
import { translator } from '../lib/dashboard/day/texts.mjs';
import { CALLS_TEXTS } from '../lib/dashboard/day/pages/calls.mjs';
import { CALL_TEXTS } from '../lib/dashboard/day/pages/call.mjs';

const LIST = '/dashboard/day/calls';
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(200, 7)]);
const flat = (html) => html.replace(/<(style|script)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '’').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const text = async (h, path, cookie) => (await h.get(path, cookie)).text();
const live = (html) => partOf(html, 'live');
const rows = (html) => [...html.matchAll(/<li class="cr[^"]*"[^>]*data-call="([^"]+)"/g)].map((m) => m[1]);
const row = (html, id) => html.split(`data-call="${id}"`)[1]?.split('</li>')[0] ?? '';
let n = 0;
/** A phone call as the PC sends it, with its recording when `audio` is 'stored'. */
function phone(h, { minutes = 60, caller = '+966500000101', seconds = 125, reason = 'goodbye', audio = 'stored', details = {}, summary = 'Asked about a villa', turns = [], staff = null, listings = {} } = {}) {
  n += 1;
  const id = `bona-20261224-${String(n).padStart(6, '0')}-ee74ea`;
  const started = NOW - minutes * 60_000;
  const out = h.calls.upsertPhone({ schema: 'bona-call-record/1', call_id: id, started_at: new Date(started).toISOString(), ended_at: new Date(started + seconds * 1000).toISOString(), duration_s: seconds,
    caller, end_reason: reason, language: 'Arabic', summary, details, listings, turns, audio: { status: audio === 'stored' ? 'ok' : audio }, ...(staff ? { staff } : {}) });
  assert.equal(out.ok, true, JSON.stringify(out));
  if (audio === 'stored') assert.equal(h.calls.storeAudio(id, MP3).ok, true);
  return id;
}

/* ---------------- the list ---------------- */

test('the list: newest first under its day, who it was, how it went, and a mark where there is a recording', () => withDay(async (h) => {
  h.client('L1', { phone_e164: '966500000101', name: 'Layan Bashir' });
  const a = phone(h, { minutes: 30 }); const b = phone(h, { minutes: 60 * 20, caller: '+966500000555', audio: 'declined', summary: 'Call me on 0500000555 please' });
  h.call('bona-20261220-101010-m00007', { minutes: 60 * 24 * 4, caller: null });
  h.calls.addWeb({ callId: 'rtc_abc123', startedAt: NOW - 45 * 60_000, seconds: 40, locale: 'en', endedBy: 'visitor', transcript: '' });
  const html = live(await text(h, LIST, await h.login(OWNER)));
  assert.deepEqual(rows(html), [a, 'rtc_abc123', b, 'bona-20261220-101010-m00007']);
  assert.deepEqual([...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]), ['Today', 'Yesterday', 'Sunday, 20 December']);
  assert.match(flat(row(html, a)), /Layan Bashir 10:10 .*2 min 05 s.*Ended with goodbyes.*Recording.*Asked about a villa/);
  assert.match(row(html, a), new RegExp(`href="${hrefOf('call', a)}"`)); assert.match(row(html, a), new RegExp(`href="${hrefOf('client', 'L1')}"`));
  assert.match(flat(row(html, 'rtc_abc123')), /Website visitor/); assert.match(flat(row(html, 'rtc_abc123')), /Call on the website 40 s Visitor ended it$/, 'the server’s English line about a website call only repeats this');
  assert.match(flat(row(html, b)), /…0555/); assert.doesNotMatch(row(html, b), /Recording/);
  assert.doesNotMatch(html, /500000555|500000101/, 'a list never shows a whole number, also not one that stands in a summary');
  assert.match(flat(row(html, 'bona-20261220-101010-m00007')), /Hidden number.*Missed call/); assert.doesNotMatch(flat(row(html, 'bona-20261220-101010-m00007')), /0 s/);
}));

test('the four filters with their counts, kept from page to page; a filter with nothing in it says so', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  for (let i = 0; i < 53; i += 1) phone(h, { minutes: 10 + i, audio: 'missing' });
  h.call('bona-20261224-101010-m00008', { minutes: 5, caller: '966500000777' });
  const first = live(await text(h, LIST, owner));
  assert.equal(rows(first).length, 50); assert.match(flat(first), /All 54/); assert.match(flat(first), /Missed 1/); assert.match(flat(first), /Phone 54/); assert.match(flat(first), /Website 0/);
  assert.match(flat(first), /1–50 of 54/); assert.match(first, new RegExp(`href="${LIST}\\?page=2"`));
  const second = live(await text(h, `${LIST}?show=phone&page=2`, owner));
  assert.equal(rows(second).length, 4); assert.match(second, new RegExp(`href="${LIST}\\?show=phone&amp;page=1"`)); assert.match(second, /aria-current="true"[^>]*>Phone/);
  assert.equal(rows(live(await text(h, `${LIST}?page=99`, owner))).length, 4, 'past the end: the last page');
  assert.equal(rows(live(await text(h, `${LIST}?show=nonsense`, owner))).length, 50);
  assert.match(flat(live(await text(h, `${LIST}?show=web`, owner))), /No calls from the website/);
  assert.deepEqual(rows(live(await text(h, `${LIST}?show=missed`, owner))), ['bona-20261224-101010-m00008']);
}));

test('no calls at all, in both languages', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  assert.match(flat(live(await text(h, LIST, owner))), /No calls yet/);
  assert.match(flat(live(await text(h, LIST, `${owner}; bona_lang=ar`))), /لا توجد مكالمات بعد/);
}));

test('a call Bona placed names who was called; ring time is not a talk', () => withDay(async (h) => {
  h.call('bona-20261224-090000-aaaaaa', { minutes: 20, caller: '966500000888', missed: 0, seconds: 38, direction: 'outbound' });
  h.db.db.prepare("UPDATE calls SET end_reason = 'no answer' WHERE call_id = 'bona-20261224-090000-aaaaaa'").run();
  const owner = await h.login(OWNER);
  const words = flat(row(live(await text(h, LIST, owner)), 'bona-20261224-090000-aaaaaa'));
  assert.match(words, /…0888.*Outgoing call.*No answer/); assert.doesNotMatch(words, /38 s/);
  assert.doesNotMatch(flat(live(await text(h, `${LIST}/bona-20261224-090000-aaaaaa`, owner))), /38 s/);
}));

/* ---------------- who sees what: the same as on the old pages ---------------- */

test('signed out: the login; staff and another owner get a 404 while the look is old, and the page when it is new', () => withDay(async (h) => {
  const id = phone(h);
  for (const path of [LIST, `${LIST}/${id}`]) {
    const out = await h.get(path); assert.equal(out.status, 302); assert.match(out.headers.get('location'), /^\/dashboard\/login/);
  }
  assert.equal((await h.get(`/dashboard/calls/${id}/audio`)).status, 401, 'a recording is never open');
  const staff = await h.login(STAFF); const other = await h.login(OTHER_OWNER);
  for (const cookie of [staff, other]) for (const path of [LIST, `${LIST}/${id}`]) assert.equal((await h.get(path, cookie)).status, 404);
  h.team.setSetting('dashboard_look', 'new');
  for (const cookie of [staff, other]) for (const path of [LIST, `${LIST}/${id}`]) assert.equal((await h.get(path, cookie)).status, 200);
}));

test('staff: a client outside the inbox stays without a name and without a link, in the list and on the call; no delete, no call button', () => withDay(async (h) => {
  h.client('OUT', { phone_e164: '966500000101', name: 'Hidden From Staff', inbox_state: null });
  h.client('IN', { phone_e164: '966500000102', name: 'Seen By Staff' });
  const a = phone(h); const b = phone(h, { caller: '+966500000102' });
  h.team.setSetting('dashboard_look', 'new');
  const staff = await h.login(STAFF); const owner = await h.login(OWNER);
  const list = await text(h, LIST, staff);
  assert.doesNotMatch(list, /Hidden From Staff|clients\/OUT/); assert.match(flat(row(live(list), b)), /Seen By Staff/); assert.match(flat(row(live(list), a)), /…0101/);
  const page = await text(h, `${LIST}/${a}`, staff);
  assert.doesNotMatch(page, /Hidden From Staff|clients\/OUT/); assert.match(page, /\+966 ?50 ?000 ?0101|\+966500000101/, 'the old call page shows staff the whole number too');
  assert.doesNotMatch(page, /\/delete"|data-dial=/);
  assert.match(await text(h, `${LIST}/${a}`, owner), /Hidden From Staff/); assert.match(await text(h, `${LIST}/${a}`, owner), /\/delete"/);
  const old = flat(await text(h, `/dashboard/calls/${a}?look=old`, staff));
  assert.match(old, /966/); assert.doesNotMatch(old, /Hidden From Staff/);
}, { extra: withCalls }));

test('the call button: the owner’s, only while calling is on, only for a number Bona’s line may call', () => withDay(async (h) => {
  const a = phone(h); const hidden = phone(h, { caller: 'hidden' }); const abroad = phone(h, { caller: '+447700900123' });
  h.call('bona-20261224-101010-m00009', { minutes: 5, caller: '966500000777' });
  h.team.setSetting('dashboard_look', 'new');
  const owner = await h.login(OWNER); const staff = await h.login(STAFF);
  assert.match(await text(h, `${LIST}/${a}`, owner), new RegExp(`data-dial="call" data-dial-id="${a}"[^>]* hidden>`));
  for (const id of [hidden, abroad]) assert.doesNotMatch(await text(h, `${LIST}/${id}`, owner), /data-dial=/);
  const list = live(await text(h, LIST, owner));
  assert.match(row(list, 'bona-20261224-101010-m00009'), /data-dial="call"/, 'a missed call can be called back from the list'); assert.doesNotMatch(row(list, a), /data-dial=/);
  assert.doesNotMatch(await text(h, LIST, staff), /data-dial=/);
  h.team.setSetting('phone_dial', '0');
  assert.doesNotMatch(await text(h, `${LIST}/${a}`, owner), /data-dial=/); assert.doesNotMatch(await text(h, LIST, owner), /data-dial=/);
}, { extra: withCalls }));

/* ---------------- one call ---------------- */

test('one call: everything the old page says about it', () => withDay(async (h) => {
  h.client('L1', { phone_e164: '966500000101', name: 'Layan Bashir' });
  const id = phone(h, { staff: { name: 'Demo Agent', spans: [1] }, listings: { shown: [HOME.id], found: [] },
    details: { name: 'Layan', need: 'buy', property_type: 'villa', area: 'Al Rawdah', budget: '2 million', timing: 'this month', viewing_times: 'Sunday after five', callback_number: '0500000109', notes: 'Wants parking', paused: true, listing_ids: [] },
    turns: [{ role: 'assistant', text: 'Welcome to Bona', t: 1.2 }, { role: 'caller', text: 'السلام عليكم', t: 4 }] });
  const page = await text(h, `${LIST}/${id}`, await h.login(OWNER));
  const words = flat(page);
  assert.match(page, new RegExp(`<audio controls preload="none" src="/dashboard/calls/${id}/audio"`));
  for (const w of ['Layan Bashir', 'Incoming call', 'Thursday, 24 December 09:40', '2 min 05 s', 'Ended with goodbyes', 'Arabic', 'The line was paused', 'Demo Agent', 'Took over from the assistant',
    'Asked about a villa', 'Layan', 'buy', 'villa', 'Al Rawdah', '2 million', 'this month', 'Sunday after five', '0500000109', 'Wants parking', 'Welcome to Bona', 'السلام عليكم', HOME.id]) assert.ok(words.includes(w), w);
  assert.match(page, new RegExp(`href="${hrefOf('client', 'L1')}"`)); assert.match(page, new RegExp(`href="${hrefOf('listing', HOME.id)}"`)); assert.match(page, new RegExp(`/dashboard/day/photo/${HOME.id}"`));
  assert.match(page, new RegExp(`href="https://bona\\.example\\.test/[^"]*${HOME.slug}`), 'its public page');
  assert.match(partOf(page, 'words'), /<bdi[^>]*>1 s<\/bdi>/);
}));

test('a home that left the site: its number once, and that it is not there now', () => withDay(async (h) => {
  const id = phone(h, { listings: { shown: ['BONA-999'], found: [] } });
  const words = flat(partOf(await text(h, `${LIST}/${id}`, await h.login(OWNER)), 'homes'));
  assert.equal(words.split('BONA-999').length - 1, 1); assert.match(words, /Not on the website now/);
}));

test('the list says which website calls left a client', () => withDay(async (h) => {
  h.calls.addWeb({ callId: 'rtc_a', startedAt: NOW - 45 * 60_000, seconds: 40, locale: 'ar', endedBy: 'visitor', leadCaptured: true, transcript: '' }); h.calls.addWeb({ callId: 'rtc_b', startedAt: NOW - 50 * 60_000, seconds: 40, locale: 'ar', endedBy: 'visitor', transcript: '' });
  const list = live(await text(h, LIST, await h.login(OWNER)));
  assert.match(flat(row(list, 'rtc_a')), /Saved as a client/); assert.doesNotMatch(flat(row(list, 'rtc_b')), /Saved/);
}));

test('a website call: text only, its page, and whether a client was saved', () => withDay(async (h) => {
  h.client('L1', { name: 'Layan Bashir' });
  h.calls.addWeb({ callId: 'rtc_abc123', startedAt: NOW - 45 * 60_000, seconds: 40, locale: 'ar', endedBy: 'visitor', leadId: 'L1', page: '/ar/x/', transcript: '' });
  h.calls.addWeb({ callId: 'rtc_abc124', startedAt: NOW - 50 * 60_000, seconds: 40, locale: 'en', endedBy: 'abandoned', transcript: '' });
  const owner = await h.login(OWNER);
  const saved = await text(h, `${LIST}/rtc_abc123`, owner);
  assert.match(flat(saved), /Saved as a client/); assert.match(flat(saved), /\/ar\/x\//); assert.doesNotMatch(saved, /<audio/); assert.doesNotMatch(saved, /id="rec"/);
  const none = flat(await text(h, `${LIST}/rtc_abc124`, owner));
  assert.match(none, /Nothing was saved/); assert.match(none, /Page left open/); assert.match(none, /Language English/);
}));

test('why there is no recording, in words', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  for (const [audio, words] of [['declined', /declined the recording/], ['missing', /could not record/], ['failed', /could not be made/], ['ok', /on its way/], ['pending', /on its way/]]) {
    const page = await text(h, `${LIST}/${phone(h, { audio })}`, owner);
    assert.match(flat(partOf(page, 'rec')), words, audio); assert.doesNotMatch(page, /<audio/);
  }
  const old = phone(h);
  h.db.db.prepare("UPDATE calls SET audio_file = NULL, audio_status = 'expired' WHERE call_id = ?").run(old);
  assert.match(flat(partOf(await text(h, `${LIST}/${old}`, owner), 'rec')), /two years/);
}));

test('the player is never drawn again while the page is read again; a recording on its way is', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  assert.doesNotMatch(await text(h, `${LIST}/${phone(h)}`, owner), /<section class="box[^"]*" id="rec" data-again>/);
  assert.match(await text(h, `${LIST}/${phone(h, { audio: 'ok' })}`, owner), /<section class="box[^"]*" id="rec" data-again>/);
}));

test('a recording that comes while the page is open: its player then stays, so listening is not cut off every minute', () => withDay(async (h) => {
  const id = phone(h, { audio: 'ok' });
  const p = await open(h, await h.login(OWNER), `${LIST}/${id}`, ['day.js']);
  assert.match(p.one('rec').textContent, /on its way/);
  assert.equal(h.calls.storeAudio(id, MP3).ok, true);
  await p.api.redraw();
  const player = p.one('rec').querySelector('audio'); assert.ok(Boolean(player), 'the player is there');
  await p.api.redraw(); await p.api.redraw();
  assert.ok(p.one('rec').querySelector('audio') === player, 'the same player, not a new one');
}));

test('a call that came while the question is open: the delete is refused, the number is drawn again, nothing is gone', () => withDay(async (h) => {
  const a = phone(h); phone(h, { minutes: 90 });
  const p = await open(h, await h.login(OWNER), `${LIST}/${a}`, ['day.js']);
  const all = () => p.one('del').querySelectorAll('form').find((f) => f.querySelector('[name="scope"]').value === 'caller');
  phone(h, { minutes: 5 });
  p.click(all().querySelector('button')); await until(() => /Not deleted: the number of calls has changed/.test(p.toast()), 'the refusal');
  assert.equal(h.calls.count(), 3); assert.match(p.one('del').textContent, /3 calls/);
  p.click(all().querySelector('button')); await until(() => p.went.length > 0, 'the list'); assert.equal(h.calls.count(), 0);
}));

test('a call that is not there is a 404 with the way back, and what a caller said is never markup', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const gone = await h.get(`${LIST}/bona-20261224-999999-ee74ea`, owner);
  assert.equal(gone.status, 404); const words = await gone.text(); assert.match(flat(words), /This call is not here/); assert.match(words, new RegExp(`href="${LIST}"`));
  assert.equal((await h.get(`${LIST}/..%2F..%2Fx`, owner)).status, 404);
  const bad = '<img src=x onerror=alert(1)>';
  const id = phone(h, { summary: bad, details: { name: bad, notes: bad }, staff: { name: bad }, turns: [{ role: 'caller', text: bad, t: 1 }] });
  for (const path of [LIST, `${LIST}/${id}`]) { const html = await text(h, path, owner); assert.doesNotMatch(html, /<img src=x/); assert.match(html, /&lt;img src=x/); }
}));

/* ---------------- delete ---------------- */

test('delete asks first and says what goes; "every call from this person" says how many, and only where there are more', () => withDay(async (h) => {
  const a = phone(h); phone(h, { minutes: 90 }); phone(h, { minutes: 95 }); const single = phone(h, { caller: '+966500000333' }); const hidden = phone(h, { caller: 'hidden' });
  const owner = await h.login(OWNER);
  const part = partOf(await text(h, `${LIST}/${a}`, owner), 'del');
  const panels = part.split('<details class="when"').slice(1);
  assert.equal(panels.length, 2); for (const p of panels) assert.match(p, /<summary[\s\S]*<\/summary>[\s\S]*<form[^>]*\/delete"/, 'the button that deletes stands behind the question');
  assert.doesNotMatch(part.split('<details')[0], /<form/);
  assert.match(panels[0], /name="scope" value="call"/); assert.match(flat(panels[0]), /cannot be undone/);
  assert.match(panels[1], /name="scope" value="caller"/); assert.match(flat(panels[1]), /All 3 calls/);
  assert.doesNotMatch(partOf(await text(h, `${LIST}/${single}`, owner), 'del'), /value="caller"/);
  const h1 = partOf(await text(h, `${LIST}/${hidden}`, owner), 'del');
  assert.doesNotMatch(h1, /value="caller"/); assert.match(flat(h1), /hidden number/);
}));

test('the delete says that a saved client stays, and only where there is one', () => withDay(async (h) => {
  h.client('L1', { phone_e164: '966500000101', name: 'Layan Bashir' });
  const a = phone(h); const nobody = phone(h, { caller: '+966500000333' }); const owner = await h.login(OWNER);
  assert.match(flat(partOf(await text(h, `${LIST}/${a}`, owner), 'del')), /Only calls are deleted here: the saved client stays/);
  assert.doesNotMatch(flat(partOf(await text(h, `${LIST}/${nobody}`, owner), 'del')), /the saved client stays/);
}));

test('deleting from the page with the script: the calls go, the list opens and says so, with what is left', () => withDay(async (h) => {
  const a = phone(h); phone(h, { minutes: 90 }); const other = phone(h, { caller: '+966500000333' });
  const owner = await h.login(OWNER);
  const p = await open(h, owner, `${LIST}/${a}`, ['day.js']);
  const form = p.one('del').querySelectorAll('form').find((f) => f.querySelector('[name="scope"]').value === 'caller');
  p.click(form.querySelector('button'));
  await until(() => p.went.length > 0, 'the list');
  assert.equal(p.went[0], `${LIST}?ok=deleted&left=0`);
  assert.equal(h.calls.count(), 1); assert.ok(h.calls.get(other));
  assert.match(flat(live(await text(h, p.went[0], owner))), /The calls and their recordings are deleted/);
  assert.match(flat(live(await text(h, `${LIST}?ok=deleted&left=2`, owner))), /not removed from the server yet: 2/);
  assert.doesNotMatch(flat(live(await text(h, `${LIST}?ok=other`, owner))), /deleted/);
}));

test('deleting without the script comes back to the new list; a refusal to the call, with a word; staff may not', () => withDay(async (h) => {
  const a = phone(h); const owner = await h.login(OWNER); const staff = await h.login(STAFF);
  assert.equal((await h.form(`/v1/admin/calls/${a}/delete`, { _dash: '1', scope: 'call', back: 'day' }, staff)).status, 403); assert.ok(h.calls.get(a));
  const gone = await h.form('/v1/admin/calls/bona-20261224-999999-ee74ea/delete', { _dash: '1', scope: 'call', back: 'day' }, owner);
  assert.equal(gone.headers.get('location'), `${LIST}/bona-20261224-999999-ee74ea?error=failed`);
  assert.match(flat(await text(h, `${LIST}/${a}?error=failed`, owner)), /Not deleted/);
  const old = await h.form(`/v1/admin/calls/${phone(h)}/delete`, { _dash: '1', scope: 'call' }, owner);
  assert.equal(old.headers.get('location'), '/dashboard/calls?ok=deleted', 'the old page as before');
  const res = await h.form(`/v1/admin/calls/${a}/delete`, { _dash: '1', scope: 'call', back: 'day' }, owner);
  assert.equal(res.status, 303); assert.equal(res.headers.get('location'), `${LIST}?ok=deleted`); assert.equal(h.calls.get(a), null);
}));

/* ---------------- addresses and words ---------------- */

test('the old addresses go to the new pages with their query; the recording stays where it is', () => {
  const q = (s = '') => new URLSearchParams(s);
  assert.equal(newFor('/dashboard/calls', q('show=missed')), LIST); assert.equal(newFor('/dashboard/calls/bona-1', q()), `${LIST}/bona-1`);
  assert.equal(newFor('/dashboard/calls/bona-1/audio', q()), null); assert.equal(hrefOf('call', 'bona-1'), `${LIST}/bona-1`);
});

test('every way a call can end has its words in both languages; an unknown one shows as it came', () => {
  const en = translator('en', CALLS_TEXTS); const ar = translator('ar', CALLS_TEXTS);
  for (const code of REASON_CODES) { assert.ok(reasonWords(en, code).length > 2, code); assert.match(reasonWords(ar, code), /[\u0600-\u06FF]/, code); }
  assert.equal(reasonWords(en, 'new thing'), 'new thing'); assert.equal(reasonWords(en, null), ''); assert.equal(reasonWords(en, 'constructor'), 'constructor');
  // Every reason that the old look names has its words here; one without them would show as it came, and never break the list.
  assert.deepEqual(REASON_CODES.filter((code) => !Object.hasOwn(CALL_WORDS, `r_${code.replace(/ /g, '_')}`)), []);
  assert.equal(reasonWords(en, 'cap', {}), 'cap'); assert.throws(() => en('r_no_such_reason'), 'the texts themselves are strict');
  assert.deepEqual([0, 45, 60, 125].map((s) => durationWords(s, 'en')), ['0 s', '45 s', '1 min 00 s', '2 min 05 s']); assert.equal(durationWords(125, 'ar'), '2 د 05 ث');
  for (const texts of [CALLS_TEXTS, CALL_TEXTS]) for (const [k, v] of Object.entries(texts)) { assert.equal(v.length, 2, k); assert.match(v[1], /[\u0600-\u06FF]/, k); assert.doesNotMatch(v[0], /\.$/, k); }
});

test('Arabic: right to left, the words of the page, the day in Arabic', () => withDay(async (h) => {
  const id = phone(h, { audio: 'declined' }); const owner = `${await h.login(OWNER)}; bona_lang=ar`;
  const list = await text(h, LIST, owner); assert.match(list, /dir="rtl"/); assert.match(flat(live(list)), /اليوم/); assert.match(flat(live(list)), /مكالمة واردة/);
  const page = flat(await text(h, `${LIST}/${id}`, owner)); assert.match(page, /رفض المتصل التسجيل/); assert.match(page, /العربية/);
}));
