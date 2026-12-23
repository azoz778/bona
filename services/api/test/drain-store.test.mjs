/** R3-BONA-API-1: app.drain and the server close handler end the open website chats with why 'restart'. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../index.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { DEFAULT_ORIGINS } from '../lib/cors.mjs';

// Every temp folder this file makes is remembered and removed when the test process ends, also after a failed test.
// Only the exact paths mkdtemp returned are removed (never TMPDIR itself, HOME, or a parent).
const MADE_TMP_DIRS = new Set();
process.on('exit', () => { for (const d of MADE_TMP_DIRS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.azoz.uk' });

function make() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-drain-'));
  MADE_TMP_DIRS.add(dataDir);
  const app = createApp({
    config: {
      port: 0, host: '127.0.0.1', siteUrl: 'https://bona.azoz.uk', publicApi: 'https://bona-api.azoz.uk', dataDir, inventoryFile: WORKTREE_LISTINGS,
      origins: DEFAULT_ORIGINS, toolToken: 'a'.repeat(32), retellApiKey: 'test', retellMock: true, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice',
      maxBodyBytes: 16 * 1024, chatRatePerMin: 30, tokenRatePerMin: 6, toolRatePerMin: 600, toolAuthFailRatePerMin: 10, allowQueryToken: false,
      maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40, dashCookieDays: 30, env: {}, ids: {}, version: '1.0.0', trustedProxies: [],
    },
    inventory, probeRetell: async () => 'ok', log: () => {},
  });
  return { app, store: app.store, dataDir };
}

const chats = (dataDir) => {
  const f = path.join(dataDir, 'chats.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

test('drain writes one chats.jsonl line per open brain chat (end: restart), Retell sessions stay skipped, a second drain adds none', async () => {
  const { app, store, dataDir } = make();
  try {
    const brain = store.createSession({ chatId: 'web:1', greeting: 'Hello' });
    brain.engine = 'brain';
    store.addHistory(brain.sessionId, 'user', 'hi');
    const retell = store.createSession({ chatId: 'chat_r' });
    retell.engine = 'retell';
    await app.drain({ waitMs: 50 });
    let lines = chats(dataDir);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].end, 'restart');
    assert.equal(lines[0].sessionId, brain.sessionId);
    assert.match(lines[0].transcript, /User: hi/);
    await app.drain({ waitMs: 50 });
    assert.equal(chats(dataDir).length, 1, 'no duplicate');
  } finally {
    await app.dana.stop();
    app.db.close();
  }
});
