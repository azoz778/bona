// bona.u91.flow.2 (R3-BONA-SITE-INTAKE-6): `remove`, `hide`, `sold` and `price` are answered at the git push. The
// daemon then watches the live /social-catalogue.json, detached and outside the intake lock, and sends the existing
// msg.notLive when the change does not show in time. index.mjs's own handleCommand / publishEdit run on a temp clone
// (test/daemon-harness.mjs); git and the build are fakes, the catalogue is an injected fetch. No network. All names and
// numbers are made up.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import * as publish from '../lib/publish.mjs';
import * as msg from '../lib/messages.mjs';
import { parseCommand } from '../lib/commands.mjs';
import { loadDaemon } from './daemon-harness.mjs';

const JID = '120363000000000099@g.us';
const SITE = 'https://bona.invalid';
const ID = 'BONA-W990';
const SLUG = 'example-villa-al-mithal';
const LISTING = {
  id: ID, slug: SLUG, status: 'available', category: 'buy', type: 'villa',
  title: { en: 'Example Villa', ar: 'فيلا مثال' }, price: { amount: 1000000, currency: 'SAR', onRequest: false },
  images: [{ src: `/listings/${SLUG}/01.jpg`, thumb: `/listings/${SLUG}/01-thumb.jpg`, alt: 'one' }, { src: `/listings/${SLUG}/02.jpg`, thumb: `/listings/${SLUG}/02-thumb.jpg`, alt: 'two' }],
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A clone with one intake listing, a daemon on it, and a live catalogue that shows the state BEFORE the edit for the
 * first `deployAfter` reads and the pushed listings.json after that (Infinity = the deploy never lands). `clockMs` is
 * the watch's time limit in the test: short when it has to run out, long when the check ends as soon as it passes
 * (a loaded test runner must not turn a pass into a time-out).
 */
async function world(run, { deployAfter = Infinity, hangFetch = false, hidden = false, editLiveCheckMs = 60000, clockMs = deployAfter === Infinity ? 300 : 10000 } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-edit-live-'));
  try {
    const repo = path.join(tmp, 'repo');
    const data = path.join(tmp, 'data');
    const inbox = path.join(repo, 'scripts', 'curate', 'inbox');
    const listingsJson = path.join(repo, 'src', 'data', 'listings.json');
    fs.mkdirSync(inbox, { recursive: true });
    fs.mkdirSync(path.dirname(listingsJson), { recursive: true });
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(inbox, `${SLUG}.json`), JSON.stringify({ ...LISTING, hidden }, null, 2));
    // build.mjs's stand-in: listings.json = the inbox records that are not hidden, without the intake bookkeeping.
    const build = () => {
      const out = fs.readdirSync(inbox).filter((n) => n.endsWith('.json'))
        .map((n) => JSON.parse(fs.readFileSync(path.join(inbox, n), 'utf8')))
        .filter((l) => l.hidden !== true)
        .map(({ hidden, _intake, ...l }) => l);
      fs.writeFileSync(listingsJson, JSON.stringify(out, null, 2));
    };
    build();
    const cfg = {
      repo, data, site: SITE, intakeDir: path.join(data, 'intake'), statePath: path.join(data, 'intake-state.json'),
      lockPath: path.join(data, 'intake.lock'), ownerJid: '966500000000@s.whatsapp.net', sendReplies: true,
      pollMs: 20000, lockWaitMs: 5000, liveCheckMs: 1000, editLiveCheckMs, gitRemote: 'origin', gitBranch: 'main',
    };
    const before = JSON.parse(fs.readFileSync(listingsJson, 'utf8'));
    const w = { cfg, sent: [], commits: [], reads: 0, watches: [], calls: [], release: null };
    const gate = new Promise((r) => { w.release = r; });
    const fetchImpl = async (url, opts) => {
      assert.equal(url, `${SITE}/social-catalogue.json`);
      assert.equal(opts?.redirect, 'error');
      if (hangFetch) await gate;
      const listings = w.reads++ < deployAfter ? before : JSON.parse(fs.readFileSync(listingsJson, 'utf8'));
      return new Response(JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), listings }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const evo = {
      findMessages: async () => ({ records: [], pages: 1 }),
      sendText: async (jid, text) => { assert.equal(jid, JID); w.sent.push(text); },
      downloadMedia: async () => { throw new Error('no download in this test'); },
    };
    const fakes = {
      './lib/publish.mjs': {
        assertCleanTree: async () => ({ recovered: false }),
        gitPull: async () => {},
        rebuild: async () => { build(); },
        gitCommitPush: async (r, message) => { w.commits.push(message); return { sha: 'f'.repeat(40), staged: [] }; },
        resetTree: async () => true,
        // The daemon's own call, recorded; the real poller with a short clock and the fake catalogue.
        waitForCatalogue: (url, check, opts) => {
          w.calls.push({ url, timeoutMs: opts?.timeoutMs, lockHeld: fs.existsSync(cfg.lockPath) });
          const p = publish.waitForCatalogue(url, check, { ...opts, timeoutMs: clockMs, intervalMs: 10, fetchImpl });
          w.watches.push(p);
          return p;
        },
      },
    };
    const d = await loadDaemon({ cfg, evo, fakes });
    w.command = (text) => d.handleCommand({ group: { id: JID }, command: parseCommand(text) });
    /** Wait for the detached check to start and end, and for its reply (if any) to go out. */
    w.settle = async () => {
      for (let i = 0; i < 100 && !w.watches.length; i += 1) await sleep(5);
      await Promise.all(w.watches);
      await sleep(20);
    };
    await run(w, d);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const NOT_LIVE = msg.notLive(`${SITE}/properties/${SLUG}/`, 1);
const EDITS = [
  ['hide', `hide ${ID}`, /Hidden from the site/],
  ['sold', `sold ${ID}`, /Marked sold/],
  ['price', `price ${ID} SAR 1,250,000`, /Price set to SAR 1,250,000/],
  ['remove', `remove ${ID}`, /It comes off the site with the next deploy\./],
];

describe('index.mjs on fakes — an edit the site shows is checked on the live catalogue (bona.u91.flow.2)', () => {
  for (const [name, text, replyRe] of EDITS) {
    it(`${name}: the catalogue never shows it -> the reply, then msg.notLive once`, async () => {
      await world(async (w) => {
        await w.command(text);
        await w.settle();
        assert.equal(w.commits.length, 1, 'one push');
        assert.equal(w.sent.length, 2, w.sent.join(' | '));
        assert.match(w.sent[0], replyRe, 'the command\'s own reply goes out at the push, unchanged');
        assert.equal(w.sent[1], NOT_LIVE);
        assert.ok(w.reads >= 1, 'it read the catalogue');
      });
    });

    it(`${name}: the deploy lands after two reads -> the reply only, no warning`, async () => {
      await world(async (w) => {
        await w.command(text);
        await w.settle();
        assert.equal(w.sent.length, 1, w.sent.join(' | '));
        assert.match(w.sent[0], replyRe);
        assert.equal(w.reads, 3, 'two stale reads, then the deployed catalogue');
      }, { deployAfter: 2 });
    });
  }

  it('runs detached, after the lock is released, with BONA_EDIT_LIVE_CHECK_MS as its limit', async () => {
    await world(async (w) => {
      await w.command(`sold ${ID}`); // returns while the catalogue read still hangs
      for (let i = 0; i < 100 && !w.calls.length; i += 1) await sleep(5);
      assert.equal(w.calls.length, 1, 'one check started');
      assert.equal(w.calls[0].url, `${SITE}/social-catalogue.json`);
      assert.equal(w.calls[0].timeoutMs, w.cfg.editLiveCheckMs);
      assert.equal(w.calls[0].lockHeld, false, 'never under the intake lock');
      assert.equal(fs.existsSync(w.cfg.lockPath), false, 'the worker is free while the check waits');
      assert.equal(w.sent.length, 1, 'the reply is already out');
      w.release();
      await w.settle();
      assert.equal(w.sent.length, 1, 'the catalogue showed it: no warning');
    }, { deployAfter: 0, hangFetch: true });
  });

  it('sold or a price on a hidden listing changes nothing on the site: no false warning while no deploy lands', async () => {
    await world(async (w) => {
      await w.command(`sold ${ID}`);
      await w.command(`price ${ID} SAR 1,250,000`);
      await w.settle();
      assert.equal(w.commits.length, 2);
      assert.equal(w.calls.length, 2, 'both were checked');
      assert.equal(w.sent.length, 2, w.sent.join(' | '));
      assert.match(w.sent[0], /Marked sold/);
      assert.match(w.sent[1], /Price set to/);
    }, { hidden: true });
  });

  it('sold, then reserved before the deploy: the newer edit takes over, so "sold" never showing is no warning', async () => {
    await world(async (w) => {
      await w.command(`sold ${ID}`);
      await w.command(`reserved ${ID}`);
      await w.settle();
      assert.equal(w.calls.length, 2, 'both were checked');
      assert.deepEqual(w.sent.map((x) => x.split(' — ')[0]), ['✏️ Marked sold', '✏️ Marked reserved'], w.sent.join(' | '));
    }, { deployAfter: 2, clockMs: 1500 }); // the "sold" watch has to run out
    await world(async (w) => {
      await w.command(`sold ${ID}`);
      await w.command(`reserved ${ID}`);
      await w.settle();
      assert.equal(w.sent.length, 3, w.sent.join(' | '));
      assert.equal(w.sent[2], NOT_LIVE, 'no deploy: one warning, from the newest edit');
    });
  });

  it('BONA_EDIT_LIVE_CHECK_MS=0 turns the check off', async () => {
    await world(async (w) => {
      await w.command(`hide ${ID}`);
      await sleep(30);
      assert.equal(w.commits.length, 1, 'it was pushed');
      assert.equal(w.calls.length, 0);
      assert.equal(w.sent.length, 1);
    }, { editLiveCheckMs: 0 });
  });

  it('a command that is not about what the site shows (hero) starts no check', async () => {
    await world(async (w) => {
      await w.command(`hero ${ID} 2`);
      await sleep(30);
      assert.equal(w.commits.length, 1, 'it was pushed');
      assert.equal(w.calls.length, 0);
      assert.equal(w.reads, 0);
    });
  });
});

describe('waitForCatalogue and catalogueShows (lib/publish.mjs)', () => {
  const entry = { id: ID, status: 'sold', price: { amount: 1250000, currency: 'SAR', onRequest: false } };

  it('catalogueShows: gone, status, price, presence', () => {
    const { catalogueShows } = publish;
    assert.equal(typeof catalogueShows, 'function');
    assert.equal(catalogueShows([], ID, null), true, 'hide/remove: the id is gone');
    assert.equal(catalogueShows([{ id: ID }], ID, null), false, 'still listed');
    assert.equal(catalogueShows([{ ...entry, status: 'available' }], ID, entry, 'status'), false);
    assert.equal(catalogueShows([entry], ID, entry, 'status'), true);
    assert.equal(catalogueShows([], ID, entry, 'status'), false, 'missing is not "sold"');
    assert.equal(catalogueShows([{ ...entry, price: { amount: 1000000, currency: 'SAR' } }], ID, entry, 'price'), false);
    assert.equal(catalogueShows([{ ...entry, price: { amount: 1250000, currency: 'SAR', from: false } }], ID, entry, 'price'), true);
    const onRequest = { ...entry, price: { amount: null, currency: 'SAR', onRequest: true } };
    assert.equal(catalogueShows([entry], ID, onRequest, 'price'), false);
    assert.equal(catalogueShows([onRequest], ID, onRequest, 'price'), true);
    assert.equal(catalogueShows([{ id: 'BONA-W991' }, entry], ID, entry, null), true, 'show: listed again');
  });

  it('waitForCatalogue: a failed read, a body that is not JSON or has no listings is "not yet", never a pass', async () => {
    const { waitForCatalogue } = publish;
    assert.equal(typeof waitForCatalogue, 'function');
    const bodies = [new Response('down', { status: 503 }), new Response('<html>', { status: 200 }), Response.json({ version: 1 })];
    let n = 0;
    const fetchImpl = async () => { n += 1; const b = bodies.shift(); if (!b) throw new Error('offline'); return b; };
    const seen = [];
    const ok = await waitForCatalogue(`${SITE}/social-catalogue.json`, (l) => { seen.push(l); return true; }, { timeoutMs: 60, intervalMs: 5, fetchImpl });
    assert.equal(ok, false);
    assert.ok(n >= 4, 'it kept polling');
    assert.deepEqual(seen, [], 'the check never saw a bad body');
    const good = await waitForCatalogue(`${SITE}/social-catalogue.json`, (l) => l.length === 1, {
      timeoutMs: 1000, intervalMs: 5, fetchImpl: async () => Response.json({ version: 1, listings: [entry] }),
    });
    assert.equal(good, true);
  });
});
