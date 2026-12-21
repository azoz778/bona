/** The ledger of properties sent into a chat (design-bona.md §2.3) and its Riyadh day. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.mjs';
import { createLedger, riyadhDayStart } from '../lib/property-ledger.mjs';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);

test('riyadhDayStart: the day starts at 00:00 Riyadh (21:00 UTC the evening before)', () => {
  assert.equal(riyadhDayStart(Date.UTC(2026, 11, 21, 20, 59)), Date.UTC(2026, 11, 20, 21, 0));
  assert.equal(riyadhDayStart(Date.UTC(2026, 11, 21, 21, 0)), Date.UTC(2026, 11, 21, 21, 0));
});

test('record, alreadySent, countToday, listForLead', () => {
  const s = openDb(':memory:');
  let clock = NOW;
  const l = createLedger({ db: s, now: () => clock });
  assert.equal(l.alreadySent('L1', 'BONA-W001'), null);
  l.record({ leadId: 'L1', listingId: 'BONA-W001', mode: 'pdf', origin: 'bot', source: 'brochure', sendId: 'S1' });
  clock += 1000;
  l.record({ leadId: 'L1', listingId: 'BONA-W001', mode: 'link', origin: 'human', actor: 'USR-1', status: 'uncertain' });
  assert.equal(l.alreadySent('L1', 'BONA-W001').mode, 'link', 'newest first');
  assert.equal(l.alreadySent('L1', 'BONA-W001', { mode: 'pdf' }).origin, 'bot');
  assert.equal(l.alreadySent('L2', 'BONA-W001'), null);
  assert.equal(l.countToday('L1'), 2);
  assert.equal(l.countToday('L1', { origin: 'bot', mode: 'pdf' }), 1);
  clock += DAY;
  assert.equal(l.countToday('L1'), 0, 'a new Riyadh day');
  assert.equal(l.listForLead('L1').length, 2);
});

test('record refuses a bad mode, origin, status or an empty id; a bad mode filter throws', () => {
  const l = createLedger({ db: openDb(':memory:') });
  assert.throws(() => l.record({ leadId: 'L', listingId: 'X', mode: 'zip', origin: 'bot' }), RangeError);
  assert.throws(() => l.record({ leadId: 'L', listingId: 'X', mode: 'pdf', origin: 'dana' }), RangeError);
  assert.throws(() => l.record({ leadId: 'L', listingId: 'X', mode: 'pdf', origin: 'bot', status: 'failed' }), RangeError);
  assert.throws(() => l.record({ leadId: '', listingId: 'X', mode: 'pdf', origin: 'bot' }), RangeError);
  assert.throws(() => l.alreadySent('L', 'X', { mode: 'zip' }), RangeError);
});
