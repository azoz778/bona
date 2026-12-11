#!/usr/bin/env node
/**
 * Offline smoke of one representative path per Bona boundary (docs/validation-baseline.md).
 *
 *   node scripts/ci/smoke-paths.mjs          # concierge + intake, in-process, no network, no secrets
 *   node scripts/ci/smoke-paths.mjs --dist   # the website: the built dist/ (run `npm run build` first)
 *
 * Concierge: `createApp` from services/api with a scripted Retell double and an explicit config
 * (`env: {}`), so `~/.secrets/*.env` is never read; the real HTTP server listens on 127.0.0.1:0 and
 * /health, a chat session, a chat turn and one Retell tool webhook are driven through it. The SQLite
 * store lives in a temp dir that is deleted afterwards.
 * Intake: the caption and command parsers and the shared default-deny rules, in-process.
 * Website: the pages the deploy ships (EN + AR home, properties index, one listing in both languages)
 * exist in dist/ and carry the WhatsApp CTA and the hreflang pair.
 *
 * The global fetch is replaced for the run by one that refuses every host but the loopback: a code
 * change that made any of these paths reach out would fail here, not in production.
 * Exit 0 when every check passed, 1 otherwise. Prints one line per check, never a secret.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Only the in-process server may be reached; anything else is a bug in an "offline" path. */
export function guardFetch(realFetch) {
  return (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      throw new Error(`smoke: refused network call to ${url.hostname} (offline run)`);
    }
    return realFetch(input, init);
  };
}

/** A check list that records pass/fail lines instead of throwing at the first one. */
export function createReport(out = console.log) {
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok });
    out(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
    return ok;
  };
  return { check, results, get failed() { return results.filter((r) => !r.ok).length; } };
}

/* ---------------- intake ---------------- */

export async function smokeIntake(report) {
  const { parseCaption, parseCommand } = await import('../../services/intake/lib/commands.mjs');
  const { forbiddenHits } = await import('../curate/rules.mjs');

  const caption = parseCaption('#test rent SAR 45,000 per year');
  report.check('intake: caption "#test rent SAR 45,000 per year" is a dry run of a yearly rent at SAR 45,000',
    caption.dryRun === true && caption.category === 'rent' && caption.period === 'year'
      && caption.price?.amount === 45000 && caption.price?.currency === 'SAR',
    JSON.stringify({ dryRun: caption.dryRun, category: caption.category, period: caption.period, price: caption.price }));

  const price = parseCommand('price BONA-W003 4500000');
  report.check('intake: command "price BONA-W003 4500000" sets the asking price',
    price.cmd === 'price' && price.id === 'BONA-W003' && price.amount === 4500000 && price.onRequest === false,
    JSON.stringify(price));

  const licence = parseCommand('licence BONA-W003 7200012345 2027-03-01');
  report.check('intake: command "licence BONA-W003 7200012345 2027-03-01" records the REGA licence',
    licence.cmd === 'licence' && licence.adNumber === '7200012345' && licence.adExpiry === '2027-03-01',
    JSON.stringify(licence));

  const badDate = parseCommand('licence BONA-W003 7200012345 2027-02-31');
  report.check('intake: an impossible licence expiry is refused, not rounded', badDate.cmd === 'error', badDate.message ?? '');

  const hits = forbiddenHits('Call our sales office on 0501234567 for a viewing');
  report.check('intake: the shared default-deny rules catch a planted phone number', hits.length > 0,
    `${hits.length} hit(s)`);
  report.check('intake: ordinary listing copy passes the same rules',
    forbiddenHits('A sea-view villa in Obhur with a private garden').length === 0);
}

/* ---------------- concierge ---------------- */

/** A scripted Retell double, shaped like the real replies (see services/api/test/http.test.mjs). */
export function fakeRetell(listingId) {
  let n = 0;
  return {
    async createChat(body) { return { chat_id: `chat_${++n}`, agent_id: body.agent_id, chat_status: 'ongoing' }; },
    async createChatCompletion() {
      return {
        messages: [
          { role: 'tool_call_invocation', tool_call_id: 't1', name: 'search_properties', arguments: '{}' },
          { role: 'tool_call_result', tool_call_id: 't1', content: JSON.stringify({ count: 1, results: [{ id: listingId }] }) },
          { role: 'agent', content: 'One home matches. [[navigate:/properties/houses/]]', message_id: 'm1' },
        ],
      };
    },
    async endChat() { return null; },
    async createWebCall() { throw new Error('smoke: no web calls'); },
    async ping() { return { ok: true }; },
  };
}

export async function smokeConcierge(report) {
  const { createApp } = await import('../../services/api/index.mjs');
  const { createInventory, WORKTREE_LISTINGS } = await import('../../services/api/lib/inventory.mjs');
  const { DEFAULT_ORIGINS } = await import('../../services/api/lib/cors.mjs');

  const TOKEN = 'b'.repeat(32);
  const ORIGIN = 'https://bona-real-estate.com';
  const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: ORIGIN });
  const first = inventory.all()[0];
  report.check('concierge: the worktree inventory loads', Boolean(first), `${inventory.all().length} listing(s)`);
  if (!first) return;

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-smoke-'));
  const app = createApp({
    config: {
      port: 0, host: '127.0.0.1', siteUrl: ORIGIN, publicApi: 'https://api.bona-real-estate.com',
      dataDir, inventoryFile: WORKTREE_LISTINGS, origins: DEFAULT_ORIGINS, toolToken: TOKEN,
      retellApiKey: 'smoke', retellMock: false, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice',
      maxBodyBytes: 16 * 1024, chatRatePerMin: 30, tokenRatePerMin: 6, env: {}, ids: {}, version: 'smoke',
      toolRatePerMin: 600, toolAuthFailRatePerMin: 10, allowQueryToken: false, trustedProxies: [],
      maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40,
    },
    inventory,
    retell: fakeRetell(first.id),
    probeRetell: async () => 'ok',
    sendWhatsApp: async () => ({ ok: true }),
    log: () => {},
  });
  try {
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const call = (p, init = {}) => fetch(base + p, {
      ...init, headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(init.headers ?? {}) },
    });

    const health = await call('/health');
    const h = await health.json().catch(() => ({}));
    report.check('concierge: GET /health answers 200 { ok, service: "bona-api", inventory > 0 }',
      health.status === 200 && h.ok === true && h.service === 'bona-api' && h.inventory > 0,
      `status ${health.status}, inventory ${h.inventory}, retell ${h.retell}, db ${h.db}`);

    const session = await call('/v1/chat/session', { method: 'POST', body: JSON.stringify({ locale: 'en', page: { url: `${ORIGIN}/`, title: 'Bona' } }) });
    const s = await session.json().catch(() => ({}));
    report.check('concierge: POST /v1/chat/session opens a chat and greets',
      session.status === 200 && typeof s.sessionId === 'string' && typeof s.greeting === 'string' && s.greeting.length > 0,
      `status ${session.status}`);

    const turn = await call('/v1/chat/message', { method: 'POST', body: JSON.stringify({ sessionId: s.sessionId, text: 'a villa with a sea view' }) });
    const t = await turn.json().catch(() => ({}));
    const navigate = Array.isArray(t.actions) && t.actions.some((a) => a?.type === 'navigate');
    report.check('concierge: POST /v1/chat/message returns Dana\'s reply with a navigate action',
      turn.status === 200 && Array.isArray(t.messages) && t.messages.length > 0 && navigate,
      `status ${turn.status}, ${t.messages?.length ?? 0} message(s), actions ${JSON.stringify((t.actions ?? []).map((a) => a.type))}`);

    const tool = await call('/v1/tools/search_properties', {
      method: 'POST', headers: { 'X-Bona-Token': TOKEN },
      body: JSON.stringify({ call: { call_id: 'smoke_1' }, name: 'search_properties', args: {} }),
    });
    const toolBody = await tool.text();
    // The tool answers 200 even when it fails ({ error: 'tool_failed' }), so read the result itself: a JSON string
    // holding { count, results, note }. An empty or failed search is a failed check.
    const found = toolResult(toolBody);
    report.check('concierge: POST /v1/tools/search_properties (Retell webhook, token header) reads the inventory',
      tool.status === 200 && found.count > 0 && found.results.length === found.count && !found.error,
      `status ${tool.status}, ${found.error ? `error ${found.error}` : `${found.count} home(s)`}`);

    const noToken = await call('/v1/tools/search_properties', { method: 'POST', body: JSON.stringify({ args: {} }) });
    report.check('concierge: the same webhook without the token is refused', noToken.status === 401 || noToken.status === 403, `status ${noToken.status}`);

    const end = await call('/v1/chat/end', { method: 'POST', body: JSON.stringify({ sessionId: s.sessionId }) });
    report.check('concierge: POST /v1/chat/end closes the session', end.status === 200, `status ${end.status}`);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    try { app.db.close(); } catch { /* the temp dir goes anyway */ }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

/**
 * What a tool webhook's body says, as Retell reads it: the body is a JSON string whose text is the tool's JSON
 * result. Never throws: a body that is not that shape is `{ error: 'unreadable' }`.
 */
export function toolResult(body) {
  try {
    let v = JSON.parse(body);
    if (typeof v === 'string') v = JSON.parse(v);
    if (!v || typeof v !== 'object') return { error: 'unreadable', count: 0, results: [] };
    return { error: v.error ?? null, count: Number.isInteger(v.count) ? v.count : 0, results: Array.isArray(v.results) ? v.results : [] };
  } catch {
    return { error: 'unreadable', count: 0, results: [] };
  }
}

/* ---------------- website ---------------- */

export function smokeWebsite(report, distDir = path.join(ROOT, 'dist'), listingsFile = path.join(ROOT, 'src', 'data', 'listings.json'), siteFile = path.join(ROOT, 'src', 'data', 'site.json')) {
  const page = (rel) => {
    const file = path.join(distDir, rel, 'index.html');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  };
  const exists = (rel) => report.check(`website: dist/${rel}/index.html exists`, page(rel) !== null);

  if (!fs.existsSync(distDir)) {
    report.check('website: dist/ exists (run `npm run build` first)', false, distDir);
    return;
  }
  const home = page('');
  report.check('website: dist/index.html exists', home !== null);
  exists('ar');
  exists('properties');
  exists('ar/properties');

  const listings = JSON.parse(fs.readFileSync(listingsFile, 'utf8'));
  const live = listings.find((l) => l.status !== 'sold' && typeof l.slug === 'string');
  if (!live) {
    report.check('website: listings.json has a live listing to check', false);
    return;
  }
  const en = page(`properties/${live.slug}`);
  const ar = page(`ar/properties/${live.slug}`);
  report.check(`website: listing ${live.id} is built in EN and AR`, en !== null && ar !== null, `/properties/${live.slug}/`);
  if (en) {
    report.check(`website: ${live.id} EN page carries the WhatsApp CTA`, /wa\.me\//.test(en));
    report.check(`website: ${live.id} EN page carries the hreflang pair`, /hreflang="ar"/.test(en) && /hreflang="en"/.test(en));
    report.check(`website: ${live.id} EN page names the listing id`, en.includes(live.id));
  }
  if (home) {
    report.check('website: the home page carries the WhatsApp CTA', /wa\.me\//.test(home));
    // The chat switch, read the way Concierge.astro reads it: on unless site.json says `enabled: false`.
    // On: Dana's mount with its server-rendered config. Off (#106): no mount, the WhatsApp float instead.
    const chatOn = JSON.parse(fs.readFileSync(siteFile, 'utf8')).concierge?.enabled !== false;
    const mount = /\bdata-concierge\b/.test(home);
    report.check(chatOn
      ? 'website: the home page carries Dana\'s mount (site.json concierge.enabled is on)'
      : 'website: the home page has no Dana mount and shows the WhatsApp float (site.json concierge.enabled is off)',
    chatOn ? mount : !mount && /data-cta="float_whatsapp"/.test(home));
  }
}

/* ---------------- main ---------------- */

export async function main(argv = process.argv.slice(2)) {
  const dist = argv.includes('--dist');
  const report = createReport();
  const realFetch = globalThis.fetch;
  globalThis.fetch = guardFetch(realFetch);
  try {
    if (dist) smokeWebsite(report);
    else {
      await smokeIntake(report);
      await smokeConcierge(report);
    }
  } catch (err) {
    report.check(`smoke: ${dist ? 'website' : 'concierge/intake'} ran to the end`, false, err?.message ?? String(err));
  } finally {
    globalThis.fetch = realFetch;
  }
  const total = report.results.length;
  console.log(`${report.failed === 0 ? 'PASS' : 'FAIL'}: ${total - report.failed}/${total} smoke checks passed`);
  return report.failed === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
