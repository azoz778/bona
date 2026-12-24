/**
 * The real dashboard routes on a local port for the new look's tests (docs/superpowers/specs/2026-12-24-dashboard-daybook-design.md):
 * an in-memory store with the inbox and the calls, the owner's own account, a second owner account and one staff member, a clock
 * that stands at 24 Dec 2026, 10:40 in Riyadh, and a photo proxy whose fetch is a spy. Invented people only; nothing is sent.
 * `fakeWhatsApp` is the one real sender over a WhatsApp that counts what reaches it.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { openDb } from '../../lib/db.mjs';
import { createTeam } from '../../lib/team.mjs';
import { createAudit } from '../../lib/audit.mjs';
import { createCalls } from '../../lib/calls.mjs';
import { createInboxStore } from '../../lib/inbox/store.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../../lib/inventory.mjs';
import { createThumbProxy } from '../../lib/thumb-proxy.mjs';
import { createSender } from '../../lib/wa-send.mjs';
import { createDashboardRoutes } from '../../lib/dashboard/routes.mjs';

export const OWNER = '966500000900';
export const OTHER_OWNER = '966500000902';
export const STAFF = '966500000901';
export const NOW = Date.parse('2026-12-24T10:40:00+03:00');
export const at = (hhmm, day = '2026-12-24') => Date.parse(`${day}T${hhmm}:00+03:00`);
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** The HTML inside the element with this id ('' when it is not on the page). */
export function partOf(html, id) {
  const start = html.lastIndexOf('<', html.indexOf(`id="${id}"`));
  if (!html.includes(`id="${id}"`)) return '';
  const tag = /^<([a-z0-9]+)/.exec(html.slice(start))[1];
  const from = html.indexOf('>', start) + 1;
  const marks = new RegExp(`<(/?)${tag}(?=[\\s>])`, 'g');
  marks.lastIndex = from;
  for (let depth = 1, m = marks.exec(html); m; m = marks.exec(html)) { depth += m[1] ? -1 : 1; if (depth === 0) return html.slice(from, m.index); }
  return html.slice(from);
}
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);

/** `extra` for `withDay`: a server that has the key for calls through Bona's phone page (`phone_dial` is switched on too). */
export const withCalls = ({ team }) => { team.setSetting('phone_dial', '1'); return { cfg: { publicApi: 'https://api.example.test', siteUrl: 'https://bona.example.test', dashCookieDays: 30, maxBodyBytes: 16 * 1024, dialKey: 'demo-key-'.repeat(5) } }; };
/** `extra` for `withDay`: `wa.calls` holds every request that reached WhatsApp; `wa.reply(n)` decides its
 *  answer; a promise in `wa.hold` keeps that answer back until it is settled. */
export function fakeWhatsApp({ replies = true } = {}) {
  const wa = { calls: [], hold: null, reply: (n) => ({ status: 201, body: { key: { id: `KEY-${n}` } } }) };
  wa.extra = ({ db, team, inbox, now }) => {
    if (replies) team.setSetting('inbox_replies', '1');
    const fetchImpl = async (url, init) => {
      wa.calls.push(JSON.parse(init.body));
      const n = wa.calls.length;
      if (wa.hold) await wa.hold;
      const r = wa.reply(n);
      if (r === 'timeout') throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      return { ok: r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? {}) };
    };
    return { sender: createSender({ env: { EVOLUTION_API_URL: 'http://wa.test/', EVOLUTION_API_KEY: 'k', BONA_WA_INSTANCE: 'demo' }, team, inbox, db, fetchImpl, now, log: () => {} }) };
  };
  return wa;
}

const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.example.test' });
/** Two listings that are really in the file, so the tests never name a home that was taken off. */
export const [HOME, HOME2] = inventory.all().filter((l) => l.images?.[0]?.src);

export async function withDay(fn, { ownerTest = { ownerDigits: () => OWNER }, photo = null, extra = () => ({}) } = {}) {
  // The team is a month old: what came in before a person joined is not unread for them.
  let clock = NOW - 30 * DAY;
  const now = () => clock;
  const db = openDb(':memory:');
  const team = createTeam(db, { now });
  const owner = team.ensureOwner({ phone: OWNER, name: 'Demo Owner' });
  const other = team.addUser({ name: 'Second Owner', phone: OTHER_OWNER, role: 'owner' });
  const staff = team.addUser({ name: 'Demo Agent', phone: STAFF, role: 'staff' });
  clock = NOW;
  const audit = createAudit(db, { now });
  const inbox = createInboxStore(db, { now });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-day-'));
  const calls = createCalls({ db, dataDir: dir, now });
  const fetched = [];
  const photoProxy = createThumbProxy({
    siteUrl: 'https://bona.example.test', now, maxBytes: 700 * 1024,
    lookup: async () => [{ address: '93.184.216.34' }],
    fetchImpl: async (url) => { fetched.push(url); return photo ? photo(url) : new Response(JPEG, { status: 200 }); },
  });
  const sent = [];
  const logs = [];
  const routes = createDashboardRoutes({
    db, team, audit, inbox, calls, inventory, ownerTest, photoProxy, now,
    cfg: { publicApi: 'https://api.example.test', siteUrl: 'https://bona.example.test', dashCookieDays: 30, maxBodyBytes: 16 * 1024 },
    sendCode: async ({ text }) => { sent.push(text); return { ok: true }; },
    log: (o) => logs.push(o),
    // `extra`: what only some pages need (a sender over a fake WhatsApp, a history reader, the files store).
    ...extra({ db, team, inbox, now, dir }),
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    routes.handle({ req, res, url, p: url.pathname.replace(/\/+$/, '') || '/', ip: '127.0.0.1' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const go = (p, init = {}) => fetch(base + p, { redirect: 'manual', ...init });
  const get = (p, cookie) => go(p, { headers: cookie ? { Cookie: cookie } : {} });
  const form = (p, fields, cookie) => go(p, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookie ? { Cookie: cookie } : {}) },
    body: new URLSearchParams(fields).toString(),
  });
  const json = (p, body, cookie) => go(p, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bona-Dash': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body),
  });
  const cookieOf = (res, name) => res.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith(`${name}=`)) ?? null;
  async function login(phone) {
    const asked = await form('/dashboard/login/code', { _dash: '1', phone });
    await routes.auth.flush();
    const code = /(\d{6})/.exec(sent.at(-1))[1];
    const verified = await form('/dashboard/login/verify', { _dash: '1', code }, cookieOf(asked, 'bona_dash_try'));
    assert.equal(verified.status, 303);
    return cookieOf(verified, 'bona_dash');
  }
  let n = 0;
  /** An invented client. `messages`: [direction, minutes ago, text, sender kind]. */
  function client(id, { messages = [], ...over } = {}) {
    n += 1;
    const phone = over.phone_e164 ?? `9665000001${String(n).padStart(2, '0')}`;
    db.insertLead({
      lead_id: id, created: NOW - DAY, updated: NOW - DAY, phone_e164: phone, wa_jid: `${phone}@s.whatsapp.net`, name: `Client ${id}`, channel: 'whatsapp',
      stage: 'new', stage_ts: NOW - DAY, listing_id: HOME.id, inbox_state: 'in', inbox_since: NOW - DAY, ...over,
    });
    messages.forEach(([direction, minutes, text, kind], i) => {
      const ts = NOW - minutes * 60_000;
      db.db.prepare('INSERT INTO wa_messages (key_id, lead_id, jid, direction, sender_kind, text, ts) VALUES (?,?,?,?,?,?,?)')
        .run(`${id}-${i}`, id, `${phone}@s.whatsapp.net`, direction, kind ?? (direction === 'in' ? 'client' : 'staff'), text, ts);
      db.updateLead(id, { last_msg_ts: ts });
    });
    return db.getLead(id);
  }
  function call(id, { minutes, caller, missed = 1, seconds = 0, direction = 'inbound' }) {
    const started = NOW - minutes * 60_000;
    db.db.prepare(`INSERT INTO calls (call_id, kind, direction, started, ended, seconds, caller_e164, end_reason, missed, turns, details, listings, audio_status, received)
      VALUES (?, 'phone', ?, ?, ?, ?, ?, ?, ?, '[]', '{}', '{}', 'none', ?)`).run(id, direction, started, started, seconds, caller, missed ? 'missed' : 'completed', missed, started);
  }
  try {
    await fn({ db, team, audit, inbox, calls, routes, logs, owner, other, staff, get, form, json, login, client, call, fetched, inventory, tick: (ms) => { clock += ms; } });
  } finally {
    await routes.auth.flush();
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
