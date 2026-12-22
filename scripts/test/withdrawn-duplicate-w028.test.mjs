// BONA-W028 (the-river-al-salamah) is a duplicate of BONA-W021 (the-river-residences-al-salamah-jeddah):
// same project, same developer, same from-price. The owner kept W021 (22 Dec 2026), so W028 is
// withdrawn the way W009 was (rules.mjs WITHDRAWN_ADVERTISING + a register flag + a tombstone in the
// inbox + no public files) and W021 must stay exactly as it is. The risk this file guards: both
// listings are "The River", so a withdrawal matched by NAME would take W021 down too.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as rules from '../curate/rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const W028 = { id: 'BONA-W028', slug: 'the-river-al-salamah', pdfSha256: '3473fbe297e813d6324dd916770ed282cf5f4a483fc59a7b852d7d892280bf0f' };
const W021 = { id: 'BONA-W021', slug: 'the-river-residences-al-salamah-jeddah', pdfSha256: '220ccafb67086e4b940883fbc77d364b24c910434e421de5f3c33f159d3058ae' };
const json = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const inbox = (slug) => json(`scripts/curate/inbox/${slug}.json`);

test('W028 is on the permanent withdrawal list by id, slug and brochure hash, with no name', () => {
  const w = rules.WITHDRAWN_ADVERTISING.find((x) => x.id === W028.id);
  assert.ok(w, 'BONA-W028 is on the list');
  assert.equal(w.slug, W028.slug);
  assert.equal(w.pdfSha256, W028.pdfSha256);
  assert.equal(w.pdfSha256, inbox(W028.slug)._intake.pdfSha256, 'the hash is the one of the brochure it was published from');
  assert.deepEqual([...w.names], [], 'no name: W021 is the same project');
  assert.ok(Object.isFrozen(w) && Object.isFrozen(w.names));
  assert.ok(w.reason.trim() && Number.isFinite(Date.parse(w.withdrawnAt)));
});

test('the rule catches W028 and a re-send of its brochure, and never W021', () => {
  const hit = (l, extra) => rules.withdrawnAdvertising(l, extra)?.id ?? null;
  assert.equal(hit({ id: W028.id }), W028.id, 'by id');
  assert.equal(hit({ slug: W028.slug }), W028.id, 'by slug');
  assert.equal(hit({ _intake: { pdfSha256: W028.pdfSha256 } }), W028.id, 'by the brochure bytes');
  // W021, whole and in each part that it shares with W028 (project name, developer, from-price).
  assert.equal(hit(inbox(W021.slug)), null, 'the real W021 inbox record');
  assert.equal(hit({ id: W021.id, slug: W021.slug, title: { en: 'The River Residences, Al Salamah, Jeddah' }, project: { name: { en: 'The River', ar: 'ذا ريفر' } } }), null);
  assert.equal(hit({ _intake: { pdfSha256: W021.pdfSha256 } }), null, 'its own brochure');
  assert.equal(rules.withdrawnNamedIn(['The River, Al Salamah', 'ذا ريفر']), null, 'the project name is not a withdrawn name');
  const reg = rules.loadRegisterWithdrawals(ROOT);
  assert.equal(hit(inbox(W021.slug), reg), null, 'nor with the review register flags');
  assert.equal(hit({ id: W028.id }, reg), W028.id);
});

test('the site data has W021 and not W028', () => {
  const listings = json('src/data/listings.json');
  assert.equal(listings.filter((l) => l.id === W028.id || l.slug === W028.slug).length, 0);
  assert.equal(listings.filter((l) => l.id === W021.id && l.slug === W021.slug).length, 1);
  const w021 = listings.find((l) => l.id === W021.id);
  assert.equal(rules.isPublishable(w021, rules.loadRegisterWithdrawals(ROOT)), true);
});

test('the W028 files are gone and the W021 files stay', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'public/listings', W028.slug)), false, 'photos and brochure.pdf deleted');
  const dir = path.join(ROOT, 'public/listings', W021.slug);
  assert.ok(fs.existsSync(path.join(dir, 'brochure.pdf')) && fs.existsSync(path.join(dir, '01.jpg')));
});

test('the W028 inbox record is a tombstone that keeps the id, slug and brochure hash; W021 is whole', () => {
  const t = inbox(W028.slug);
  assert.equal(t.id, W028.id);
  assert.equal(t.status, 'withdrawn');
  assert.equal(t.hidden, true);
  assert.equal(t._intake.pdfSha256, W028.pdfSha256);
  assert.equal(t.images, undefined, 'no photo list');
  assert.equal(t.price, undefined, 'no copy or price');
  const idx = json('scripts/curate/inbox/_index.json');
  assert.equal(JSON.stringify(idx).includes(W028.id), true, 'the index still reserves the id');
  const w21 = inbox(W021.slug);
  assert.equal(w21.id, W021.id);
  assert.notEqual(w21.status, 'withdrawn');
  assert.ok(Array.isArray(w21.images) && w21.images.length > 0);
});

test('the review register flags W028 as withdrawn, so every channel skips it, and W021 is not flagged', () => {
  const reg = json('marketing/daily/property-reviews.json');
  assert.equal(reg[W028.id].status, 'withdrawn');
  assert.ok(reg[W028.id].withdrawnAdvertising);
  assert.equal(reg[W028.id].frames, undefined, 'no approved frames');
  const flagged = rules.registerWithdrawals(reg).map((w) => w.id);
  assert.ok(flagged.includes(W028.id) && !flagged.includes(W021.id));
  const caught = rules.withdrawnInboxListings(ROOT).map((x) => x.id);
  assert.ok(caught.includes(W028.id), 'the leftover-files check reads its tombstone');
  assert.ok(!caught.includes(W021.id));
});
