// The dashboard pause for intake (Bona controls Phase 2, S5): the gate over every new job, the
// pause cursor that pages back on resume, and the one group reply per pause.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createState } from '../lib/state.mjs';
import { createPauseGate, fetchSince, fetchUnseen, hasActionable, intakeSwitchOn, PAUSE_SLACK_SEC } from '../lib/pause.mjs';
import * as msg from '../lib/messages.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = path.join(here, '..', '..', '..', '.scratch');
let dir;
beforeEach(() => { fs.mkdirSync(scratch, { recursive: true }); dir = fs.mkdtempSync(path.join(scratch, 'intake-pause-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const OWNER = '966500000001@s.whatsapp.net';
const rec = (id, ts, message, extra = {}) => ({ key: { id, fromMe: true, remoteJid: 'g@g.us' }, messageTimestamp: ts, message, ...extra });
const pdf = (id, ts) => rec(id, ts, { documentMessage: { mimetype: 'application/pdf', fileName: 'a.pdf' } });

describe('state — the pause record', () => {
  it('survives a reload, keeps one cursor, remembers who was told, and clears', () => {
    const file = path.join(dir, 's.json');
    const s = createState(file);
    assert.equal(s.raw.pause, null);
    s.startPause(1000);
    s.startPause(2000); // a second start must not move the cursor
    s.markPauseNotified('g@g.us');
    s.markPauseNotified('g@g.us');
    const again = createState(file);
    assert.deepEqual(again.raw.pause, { since: 1000, notified: ['g@g.us'] });
    again.endPause();
    assert.equal(createState(file).raw.pause, null);
  });
});

describe('intakeSwitchOn', () => {
  it('reads <data>/switches/intake_enabled: missing = on, 0 = off, 1 = on', () => {
    assert.equal(intakeSwitchOn({ data: dir }, {}), true);
    fs.mkdirSync(path.join(dir, 'switches'));
    fs.writeFileSync(path.join(dir, 'switches', 'intake_enabled'), '0\n');
    assert.equal(intakeSwitchOn({ data: dir }, {}), false);
    fs.writeFileSync(path.join(dir, 'switches', 'intake_enabled'), '1\n');
    assert.equal(intakeSwitchOn({ data: dir }, {}), true);
    assert.equal(intakeSwitchOn({ data: path.join(dir, 'other') }, { BONA_SWITCHES_DIR: path.join(dir, 'switches') }), true);
  });
});

describe('the gate', () => {
  const mk = (on, now = 10_000) => {
    const state = createState(path.join(dir, 's.json'));
    let sw = on;
    const gate = createPauseGate({ state, switchOn: () => sw, nowSec: () => now });
    return { state, gate, set: (v) => { sw = v; } };
  };
  it('is paused exactly while the switch is off, and a running intake has no pause record', () => {
    const { gate, state, set } = mk(true);
    assert.equal(gate.paused(), false);
    assert.equal(gate.since(), null);
    set(false);
    assert.equal(gate.paused(), true);
    assert.equal(state.raw.pause, null, 'paused() alone writes nothing');
  });
  it('enter() records the cursor a little before now, once', () => {
    const { gate, state, set } = mk(true, 10_000);
    set(false);
    gate.enter();
    assert.equal(state.raw.pause.since, 10_000 - PAUSE_SLACK_SEC);
    gate.enter();
    assert.equal(gate.since(), 10_000 - PAUSE_SLACK_SEC);
  });
  it('leave() clears the record', () => {
    const { gate, state, set } = mk(true);
    set(false); gate.enter(); set(true);
    assert.equal(gate.paused(), false);
    assert.notEqual(gate.since(), null, 'a record stays until the catch-up is done');
    gate.leave();
    assert.equal(state.raw.pause, null);
  });
});

describe('fetchSince — paging back to the pause cursor', () => {
  const pagesOf = (all, size) => {
    const calls = [];
    const evo = { async findMessages(jid, { pageSize, page }) {
      calls.push(page);
      const pages = Math.ceil(all.length / size);
      return { total: all.length, pages, records: all.slice((page - 1) * size, page * size) };
    } };
    return { evo, calls };
  };
  // newest first, like Evolution: ts 100 .. 1
  const history = Array.from({ length: 100 }, (_, i) => pdf(`M${100 - i}`, 100 - i));
  it('collects every record newer than the cursor across pages and stops at the first old page', async () => {
    const { evo, calls } = pagesOf(history, 10);
    const got = await fetchSince(evo, 'g@g.us', 55, { pageSize: 10 });
    assert.deepEqual(calls, [1, 2, 3, 4, 5, 6]);
    const ids = got.map((r) => r.key.id);
    for (let n = 56; n <= 100; n++) assert.ok(ids.includes(`M${n}`), `M${n}`);
    assert.equal(got.every((r) => r.messageTimestamp >= 50), true);
  });
  it('stops at the last page, and at the page cap', async () => {
    const small = pagesOf(history.slice(0, 15), 10);
    assert.equal((await fetchSince(small.evo, 'g@g.us', 0, { pageSize: 10 })).length, 15);
    assert.deepEqual(small.calls, [1, 2]);
    const capped = pagesOf(history, 10);
    await fetchSince(capped.evo, 'g@g.us', 0, { pageSize: 10, maxPages: 3 });
    assert.deepEqual(capped.calls, [1, 2, 3]);
  });
  it('a record with no usable time counts as new', async () => {
    const odd = [rec('X', null, { conversation: 'hi' })];
    const { evo } = pagesOf(odd, 10);
    assert.equal((await fetchSince(evo, 'g@g.us', 500, { pageSize: 10 })).length, 1);
  });
});

describe('hasActionable — is there something from the owner that this pause is holding back?', () => {
  const seen = new Set(['SEEN']);
  const q = (records) => hasActionable(records, { ownerJid: OWNER, hasSeen: (id) => seen.has(id) });
  it('a brochure, a clip, any other file, or a command from the owner', () => {
    assert.equal(q([pdf('A', 1)]), true);
    assert.equal(q([rec('B', 1, { videoMessage: { caption: '' } })]), true);
    assert.equal(q([rec('C', 1, { documentMessage: { mimetype: 'text/html', fileName: 'x.html' } })]), true);
    assert.equal(q([rec('D', 1, { conversation: 'status' })]), true);
  });
  it('not: chat text, a GIF, something already seen, or somebody else', () => {
    assert.equal(q([rec('E', 1, { conversation: 'good morning' })]), false);
    assert.equal(q([rec('F', 1, { videoMessage: { gifPlayback: true } })]), false);
    assert.equal(q([pdf('SEEN', 1)]), false);
    assert.equal(q([{ ...pdf('G', 1), key: { id: 'G', fromMe: false, remoteJid: 'g@g.us', participant: '966500000099@s.whatsapp.net' } }]), false);
    assert.equal(q([]), false);
  });
});

describe('the reply', () => {
  it('says intake is paused on the dashboard and that the message is kept', () => {
    assert.match(msg.INTAKE_PAUSED, /intake is paused on the dashboard/i);
    assert.match(msg.INTAKE_PAUSED, /kept/i);
  });
});

describe('index.mjs is wired to the gate', () => {
  const src = fs.readFileSync(path.join(here, '..', 'index.mjs'), 'utf8');
  it('drain stops before taking the next job while paused; a running job is never cut', () => {
    const drain = src.slice(src.indexOf('async function drain()'), src.indexOf('// ---------------------------------------------------------------- PDF job'));
    assert.match(drain, /while \(queue\.length && !stopping\) \{\s*if \(gate\.paused\(\)\) break;[^\n]*\n\s*const job = queue\.shift\(\)/);
  });
  it('the poll loop does not poll, requeue or replay retries while paused, and kicks the queue when running', () => {
    const loop = src.slice(src.indexOf('while (!stopping) {'));
    assert.match(loop, /gate\.paused\(\)/);
    assert.match(loop, /for \(const g of groups\) await pollGroup\(g\);\n\s*if \(gate\.since\(\) !== null && groups\.length\) \{ gate\.leave\(\)/);
    assert.match(loop, /if \(queue\.length && !working\) drain\(\)/);
  });
});

describe('fetchUnseen — back to the first message the bot knows (C4b)', () => {
  const chat = (n) => Array.from({ length: n }, (_, i) => ({ key: { id: `M${n - i}` }, messageTimestamp: n - i })); // newest first
  const evoOf = (records, { stuck = false, pages } = {}) => {
    const calls = [];
    return { calls, findMessages: async (_jid, { pageSize, page }) => {
      calls.push(page);
      const at = stuck ? 0 : (page - 1) * pageSize;
      return { records: records.slice(at, at + pageSize), pages: pages ?? Math.ceil(records.length / pageSize) };
    } };
  };
  const seenTo = (n) => (id) => Number(id.slice(1)) <= n;

  it('one read while the newest page holds a message it knows', async () => {
    const evo = evoOf(chat(100));
    assert.equal((await fetchUnseen(evo, 'g', seenTo(71), { pageSize: 30 })).length, 30);
    assert.deepEqual(evo.calls, [1]);
  });

  it('reads on while a page holds only new messages, however many they are, and stops at the end of the chat', async () => {
    const evo = evoOf(chat(1000));
    assert.equal((await fetchUnseen(evo, 'g', seenTo(70), { pageSize: 30 })).length, 960);
    const all = evoOf(chat(95));
    assert.equal((await fetchUnseen(all, 'g', () => false, { pageSize: 30 })).length, 95);
    assert.deepEqual(all.calls, [1, 2, 3, 4]);
    assert.deepEqual(await fetchUnseen(evoOf([]), 'g', () => false), []);
  });

  it('a server that gives the same page again does not hold it for ever', async () => {
    const evo = evoOf(chat(1000), { stuck: true, pages: 1000 });
    assert.equal((await fetchUnseen(evo, 'g', () => false, { pageSize: 30 })).length, 30);
    assert.deepEqual(evo.calls, [1, 2]);
  });

  it('gives each message once, also when a new one moves the pages', async () => {
    const records = chat(60);
    const evo = evoOf(records);
    const read = evo.findMessages;
    evo.findMessages = async (jid, q) => { const r = await read(jid, q); if (q.page === 1) records.unshift({ key: { id: 'M61' }, messageTimestamp: 61 }); return r; };
    const ids = (await fetchUnseen(evo, 'g', () => false, { pageSize: 30 })).map((r) => r.key.id);
    assert.equal(ids.length, new Set(ids).size);
    assert.ok(ids.includes('M1'));
  });
});
