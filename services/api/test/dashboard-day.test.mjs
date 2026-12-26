/**
 * The new look's base: the setting, who may open it, where old addresses go, the language, the photo route, the frame
 * (docs/superpowers/specs/2026-12-24-dashboard-daybook-design.md).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withDay, OWNER, OTHER_OWNER, STAFF, HOME, JPEG, DAY } from './helpers/day-harness.mjs';
import { SETTINGS_DEFAULTS, SETTINGS_ALLOWED, SWITCH_KEYS, STOP_ALL_KEYS } from '../lib/team.mjs';
import { PAGES, hrefOf, newFor, menuFor } from '../lib/dashboard/day/pages.mjs';
import { TEXTS, translator, dateLong, clock, localInput, waitText } from '../lib/dashboard/day/texts.mjs';
import { ICONS } from '../lib/dashboard/day/icons.mjs';
import { ASSETS } from '../lib/dashboard/assets.mjs';

test('how long somebody waits: a message of this very minute is "1 min", never "0 min"', () => {
  const MIN = 60_000;
  assert.deepEqual([0, 20_000, MIN, 47 * MIN, 128 * MIN, 120 * MIN, 73 * 60 * MIN].map((ms) => waitText(ms, 'en')), ['1 min', '1 min', '1 min', '47 min', '2 h 8 min', '2 h', '3 d']);
  assert.equal(waitText(0, 'ar'), '1 د');
});

test('the look ships old, takes only old or new, and is not one of the 0/1 switches', () => {
  assert.equal(SETTINGS_DEFAULTS.dashboard_look, 'old');
  assert.deepEqual([...SETTINGS_ALLOWED.dashboard_look], ['old', 'new']);
  assert.ok(!SWITCH_KEYS.includes('dashboard_look'));
  assert.ok(!STOP_ALL_KEYS.includes('dashboard_look'));
});

test('old: only the owner’s own account opens the new pages; anyone else gets the 404 of an unknown page', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const other = await h.login(OTHER_OWNER);
  const staff = await h.login(STAFF);
  const page = await h.get('/dashboard/day', owner);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html lang="en" dir="ltr"/);
  for (const cookie of [other, staff]) {
    const res = await h.get('/dashboard/day', cookie);
    assert.equal(res.status, 404);
    assert.equal(await res.text(), await (await h.get('/dashboard/no-such-page', cookie)).text());
    assert.equal((await h.get(`/dashboard/day/photo/${HOME.id}`, cookie)).status, 404);
  }
  const out = await h.get('/dashboard/day');
  assert.equal(out.status, 302);
  assert.equal(out.headers.get('location'), '/dashboard/login');
}));

test('no owner number known: the new pages stay closed for every account while the look is old', () => withDay(async (h) => {
  assert.equal((await h.get('/dashboard/day', await h.login(OWNER))).status, 404);
}, { ownerTest: { ownerDigits: () => null } }));

test('the link "New look" is in the old menu only for who may open it', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const staff = await h.login(STAFF);
  assert.match(await (await h.get('/dashboard', owner)).text(), /href="\/dashboard\/day"/);
  assert.doesNotMatch(await (await h.get('/dashboard', staff)).text(), /href="\/dashboard\/day"/);
  h.team.setSetting('dashboard_look', 'new');
  assert.match(await (await h.get('/dashboard?look=old', staff)).text(), /href="\/dashboard\/day"/);
}));

test('new: every member opens it, and an old address goes to its new page with the query kept', () => withDay(async (h) => {
  const staff = await h.login(STAFF);
  assert.equal((await h.get('/dashboard', staff)).status, 200, 'old look: the old page');
  h.team.setSetting('dashboard_look', 'new');
  assert.equal((await h.get('/dashboard/day', staff)).status, 200);
  const moved = await h.get('/dashboard?ok=task', staff);
  assert.equal(moved.status, 302);
  assert.equal(moved.headers.get('location'), '/dashboard/day?ok=task');
  assert.equal((await h.get('/dashboard?look=old', staff)).status, 200);
  // The old Desk's own controls keep working: its day window and its task pages stay on it.
  assert.equal((await h.get('/dashboard?days=30', staff)).status, 200);
  assert.equal((await h.get('/dashboard?tasks_page=1', staff)).status, 200);
  // A page that is not ready stays the old one.
  assert.equal((await h.get('/dashboard/integrations', staff)).status, 200);
  h.team.setSetting('dashboard_look', 'old');
  assert.equal((await h.get('/dashboard', staff)).status, 200);
  assert.equal((await h.get('/dashboard/day', staff)).status, 404);
}));

test('the owner turns it on and off on the Team page; it is audited; staff cannot; only the two words count', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const staff = await h.login(STAFF);
  const page = await (await h.get('/dashboard/team/switches', owner)).text();
  assert.match(page, /The new dashboard/);
  assert.match(page, /action="\/v1\/admin\/look"/);
  assert.equal((await h.form('/v1/admin/look', { _dash: '1', look: 'new' }, staff)).status, 403);
  assert.equal((await h.form('/v1/admin/look', { look: 'new' }, owner)).status, 403, 'no marker');
  assert.equal((await h.form('/v1/admin/look', { _dash: '1', look: 'new' })).status, 401);
  assert.equal(h.team.getSetting('dashboard_look'), 'old');
  for (const look of ['1', '', 'NEW', undefined]) {
    assert.equal((await h.json('/v1/admin/look', { look }, owner)).status, 400);
    assert.equal(h.team.getSetting('dashboard_look'), 'old');
  }
  const on = await h.form('/v1/admin/look', { _dash: '1', look: 'new' }, owner);
  assert.equal(on.status, 303);
  assert.equal(on.headers.get('location'), '/dashboard/team/switches?ok=setting');
  assert.equal(h.team.getSetting('dashboard_look'), 'new');
  const other = await h.login(OTHER_OWNER);
  assert.equal((await h.json('/v1/admin/look', { look: 'old' }, other)).status, 200, 'the way back is any owner’s');
  const no = await h.json('/v1/admin/look', { look: 'new' }, other);
  assert.equal(no.status, 400); assert.deepEqual(await no.json(), { error: 'owner_only' });
  assert.equal(h.team.getSetting('dashboard_look'), 'old', 'turning it on for everyone is the first owner’s alone');
  const row = h.db.db.prepare("SELECT user_id, target, meta FROM audit_log WHERE action = 'setting'").get();
  assert.equal(row.user_id, h.owner.user_id);
  assert.equal(row.target, 'dashboard_look');
  assert.deepEqual(JSON.parse(row.meta), { value: 'new' });
  assert.equal((await h.json('/v1/admin/look', { look: 'old' }, owner)).status, 200);
  assert.equal(h.team.getSetting('dashboard_look'), 'old');
}));

test('the language button stores the choice and opens the same page without the parameter; Arabic is right to left', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const set = await h.get('/dashboard/day?lang=ar&x=1', owner);
  assert.equal(set.status, 302);
  assert.equal(set.headers.get('location'), '/dashboard/day?x=1');
  const c = set.headers.getSetCookie().find((v) => v.startsWith('bona_lang='));
  assert.match(c, /^bona_lang=ar; HttpOnly; Secure; SameSite=Lax; Path=\/dashboard; Max-Age=31536000$/);
  const ar = await (await h.get('/dashboard/day', `${owner}; bona_lang=ar`)).text();
  assert.match(ar, /<html lang="ar" dir="rtl"/);
  assert.match(ar, /الخميس، 24 ديسمبر/);
  assert.match(await (await h.get('/dashboard/day', `${owner}; bona_lang=xx`)).text(), /<html lang="en" dir="ltr"/);
  const odd = await h.get('/dashboard/day?lang=xx', owner);
  assert.equal(odd.status, 200);
  assert.equal(odd.headers.getSetCookie().length, 0);
}));

test('a home’s photo comes from our own address, by listing id only, and may stay in the browser for a day', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const res = await h.get(`/dashboard/day/photo/${HOME.id}`, owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.equal(res.headers.get('cache-control'), 'private, max-age=86400');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), JPEG);
  const abs = (u) => new URL(u, 'https://bona.example.test').href;
  assert.equal(h.fetched[0], abs(HOME.images[0].thumb ?? HOME.images[0].src));
  assert.equal((await h.get(`/dashboard/day/photo/${HOME.id}/large`, owner)).status, 200);
  // The site's own 1200 px copy; by number and for every other photo: dashboard-day-listings.test.mjs.
  assert.match(h.fetched[1], /-1200\.webp$/);
  const before = h.fetched.length;
  for (const id of ['BONA-99999', 'https%3A%2F%2Fevil.example%2Fx.jpg', '..%2F..%2Fetc', `${HOME.id}/huge`]) {
    assert.equal((await h.get(`/dashboard/day/photo/${id}`, owner)).status, 404, id);
  }
  assert.equal(h.fetched.length, before, 'nothing is fetched for an id that is not a listing');
  assert.equal((await h.get(`/dashboard/day/photo/${HOME.id}`)).status, 302, 'signed out: the login');
}));

test('a photo that cannot be fetched is a 404 nobody stores', () => withDay(async (h) => {
  const res = await h.get(`/dashboard/day/photo/${HOME.id}`, await h.login(OWNER));
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('cache-control'), 'no-store');
}, { photo: () => new Response('no', { status: 500 }) }));

test('the frame: the same strict CSP, no inline script, our two scripts, sign out, the old look one tap away', () => withDay(async (h) => {
  const res = await h.get('/dashboard/day', await h.login(OWNER));
  const html = await res.text();
  assert.equal(res.headers.get('content-security-policy'), (await h.get('/dashboard/login')).headers.get('content-security-policy'));
  assert.deepEqual([...html.matchAll(/<script[^>]*>/g)].map((m) => m[0]), ['<script src="/dashboard/app.js" defer>', '<script src="/dashboard/day.js" defer>']);
  assert.doesNotMatch(html, /\son[a-z]+="/);
  assert.doesNotMatch(html, /@font-face|@import|url\(/);
  assert.match(html, /<form method="post" action="\/dashboard\/logout">/);
  assert.match(html, /href="\/dashboard\?look=old"/);
  assert.match(html, /<meta name="bona-push-key"/);
  for (const m of html.matchAll(/(?:src|href|action)="([^"]*)"/g)) assert.match(m[1], /^(\/(?!\/)|#|\?lang=)/, m[1]);
  assert.ok(ASSETS.has('/dashboard/day.js'));
}));

test('links: a page that is not ready is the old page, a ready one the new page', () => {
  assert.equal(hrefOf('today'), '/dashboard/day');
  assert.equal(hrefOf('chat', 'a/b?c'), PAGES.find((p) => p.key === 'chat').page ? '/dashboard/day/inbox/a%2Fb%3Fc' : '/dashboard/inbox/a%2Fb%3Fc');
  assert.equal(hrefOf('client', 'L1'), PAGES.find((p) => p.key === 'client').page ? '/dashboard/day/clients/L1' : '/dashboard/leads/L1');
  assert.throws(() => hrefOf('nope'), /nope/);
  assert.equal(newFor('/dashboard', new URLSearchParams()), '/dashboard/day');
  assert.equal(newFor('/dashboard', new URLSearchParams('days=7')), null);
  assert.equal(newFor('/dashboard/nope', new URLSearchParams()), null);
  const seen = new Set();
  for (const p of PAGES) {
    assert.ok(!seen.has(p.key), p.key); seen.add(p.key);
    assert.ok(p.path === '/dashboard/day' || p.path.startsWith('/dashboard/day/'), p.path);
    assert.ok(p.page || p.old === null || p.old.startsWith('/dashboard'), p.key);
    if (p.icon) assert.ok(Object.hasOwn(ICONS, p.icon), p.icon);
  }
});

test('the menu: Team only for an owner, and no entry that leads nowhere', () => {
  const keys = (role) => menuFor({ role }).map((p) => p.key);
  assert.ok(keys('owner').includes('team'));
  assert.ok(!keys('staff').includes('team'));
  for (const p of menuFor({ role: 'owner' })) assert.ok(hrefOf(p.key).startsWith('/dashboard'), p.key);
});

test('texts: every key in both languages; dates and times are Riyadh’s', () => {
  for (const [k, v] of Object.entries(TEXTS)) {
    assert.equal(v.length, 2, k);
    assert.ok(v[0].trim() && v[1].trim(), k);
    assert.match(v[1], /[؀-ۿ]/, k);
  }
  assert.equal(translator('ar')('today'), TEXTS.today[1]);
  assert.throws(() => translator('en')('no_such_text'), /no_such_text/);
  const t = Date.parse('2026-12-24T22:30:00Z');
  assert.equal(dateLong(t, 'en'), 'Friday, 25 December');
  assert.equal(clock(t), '01:30');
  assert.equal(localInput(t), '2026-12-25T01:30');
  assert.equal(clock(t + DAY), '01:30');
});

test('the Team page says who can open the new look now: the owner’s own account, and another owner reads that it is not theirs', () => withDay(async (h) => {
  const row = async (cookie) => (await (await h.get('/dashboard/team', cookie)).text()).split('id="sw-look"')[1].split('</details>')[0];
  const mine = await row(await h.login(OWNER));
  assert.match(mine, /Only your own account can open the new one/); assert.match(mine, /href="\/dashboard\/day"/);
  const other = await row(await h.login(OTHER_OWNER));
  assert.match(other, /Only the first owner.s account can open the new one/); assert.doesNotMatch(other, /your own account|href="\/dashboard\/day"|<form/);
}));
