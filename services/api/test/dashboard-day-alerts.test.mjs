/** The new look's page Phone alerts: this device's switch, and what each alert means. Nothing is sent. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withDay, OWNER, STAFF } from './helpers/day-harness.mjs';

const URL_ = '/dashboard/day/alerts';
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const alerts = (over = {}) => () => ({ alerts: { configured: true, publicKey: 'PUBKEY', countFor: () => 2, forgetSession: () => 0, pruneOrphans: () => 0, notify: async () => ({}), flush: async () => {}, fundsPending: () => false, pendingCheck: () => null, ...over } });

test('this device’s switch, with the same words and marks app.js knows, and how many of my devices are on', () => withDay(async (h) => {
  const html = await (await h.get(URL_, await h.login(OWNER))).text();
  assert.equal([...html.matchAll(/data-alerts[ >]/g)].length, 1);
  for (const mark of ['data-alerts-text', 'data-alerts-on', 'data-alerts-off', 'data-w-on=', 'data-w-off=', 'data-w-denied=', 'data-w-ios=', 'data-w-iosold=', 'data-w-unsupported=', 'data-w-error=', 'data-w-offfailed=']) assert.ok(html.includes(mark), mark);
  assert.match(html, /<meta name="bona-push-key" content="PUBKEY">/);
  assert.match(text(html), /On for 2 of your devices/);
  assert.match(html, /href="\/dashboard\/day\/alerts" aria-current="page"/, 'its place in the menu');
}, { extra: alerts() }));

test('each alert by the name the phone shows, and only the ones this person can get', () => withDay(async (h) => {
  h.team.setSetting('dashboard_look', 'new');
  const owner = text(await (await h.get(URL_, await h.login(OWNER))).text());
  const staff = text(await (await h.get(URL_, await h.login(STAFF))).text());
  const sw = fs.readFileSync(new URL('../lib/dashboard/assets/sw.js', import.meta.url), 'utf8');
  for (const name of ['New Bona message', 'Bona: new chat to check', 'Bona: Dana is out of Retell credit']) {
    assert.ok(sw.includes(`['${name}'`), `the service worker still says: ${name}`);
    assert.ok(owner.includes(name), name);
    assert.equal(staff.includes(name), name === 'New Bona message', name);
  }
  for (const words of [owner, staff]) assert.match(words, /No alert while Dana answers the chat herself/);
  // lib/alerts.mjs OWNER_ALERT_REASONS: all but the credit show under the first name (sw.js), and only owners get them.
  const more = /You also get this one when Bona’s WhatsApp line or Dana needs attention/;
  assert.match(owner, more);
  assert.doesNotMatch(staff, more);
}, { extra: alerts() }));

test('without a push key on the server the page says so and shows no switch', () => withDay(async (h) => {
  const html = await (await h.get(URL_, await h.login(OWNER))).text();
  assert.doesNotMatch(html, /data-alerts/);
  assert.match(text(html), /not set up on the server/);
}));
