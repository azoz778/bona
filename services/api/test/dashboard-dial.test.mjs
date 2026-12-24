/**
 * The Call button (2026-12-18 design D14, §4.2): where the dashboard draws it (a lead's Contact card, a phone call's
 * "Call back"), for whom (the owner, while the switch is on, for a number Bona's line may call), and what app.js does
 * with a tap (one POST with the id only, a 5 s lock, the desk page opened, errors in words). Made-up numbers only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { leadDetailPage, dialButton } from '../lib/dashboard/render.mjs';
import { callDetailPage, callRow, callsPage, reasonLabel } from '../lib/dashboard/render-calls.mjs';
import { ASSETS } from '../lib/dashboard/assets.mjs';

const OWNER = { user_id: 'USR-o', name: 'Owner', role: 'owner', phone_e164: '966500000010', active: 1, created: 1 };
const STAFF = { user_id: 'USR-s', name: 'Sara', role: 'staff', phone_e164: '966500000001', active: 1, created: 1 };
const NOW = Date.parse('2026-12-18T10:00:00Z');
const LEAD = { lead_id: 'LEAD-20261218-dial0001', created: NOW - 3600_000, updated: NOW, phone_e164: '966500000041', name: 'Dial Test', stage: 'new', stage_ts: NOW };
const CALL = { call_id: 'bona-20261218-101500-aa00b1', kind: 'phone', started: NOW, seconds: 60, caller_e164: '966500000042', end_reason: 'goodbye',
  turns: [], listings: {}, details: {}, has_audio: false, audio_status: 'none', missed: 0 };
const OWN_SCRIPT = '<script src="/dashboard/app.js" defer></script>';
const BUTTON = /<button type="button" class="btn dial" data-dial="(lead|call)" data-dial-id="([^"]*)" hidden>([^<]*)<\/button>/g;
const buttonsOf = (html) => [...html.matchAll(BUTTON)].map((m) => [m[1], m[2], m[3]]);
const lead = (over = {}, me = OWNER, canDial = true) => leadDetailPage({ lead: { ...LEAD, ...over }, journey: [], now: NOW, me, canDial });
const call = (over = {}, me = OWNER, canDial = true) => callDetailPage({ call: { ...CALL, ...over }, me, canDial });

test('dialButton: a hidden button carrying only the kind and the escaped id, with a place for its message', () => {
  assert.equal(dialButton('lead', 'LEAD-1'), '<button type="button" class="btn dial" data-dial="lead" data-dial-id="LEAD-1" hidden>Call</button>'
    + '<span class="sub" data-dial-msg role="status" hidden></span>');
  assert.match(dialButton('call', 'x"<y', 'Call back'), /data-dial="call" data-dial-id="x&quot;&lt;y" hidden>Call back<\/button>/);
  assert.equal(dialButton('other', 'LEAD-1'), '');
  assert.doesNotMatch(dialButton('lead', 'LEAD-1'), /966|tel:|\son[a-z]+=/i, 'no number and no inline handler');
});

test('lead page: the Call button sits in the Contact card for the owner, with the switch on, for a callable number only', () => {
  assert.deepEqual(buttonsOf(lead()), [['lead', LEAD.lead_id, 'Call']]);
  assert.match(lead(), /<h3>Contact<\/h3><dl class="fields">\s*<dt>Phone<\/dt><dd dir="auto">\+966 50 000 0041 <button type="button" class="btn dial"/);
  assert.deepEqual(buttonsOf(lead({ phone_e164: '966112345678' })), [['lead', LEAD.lead_id, 'Call']], 'a landline');
  assert.deepEqual(buttonsOf(lead({}, STAFF)), [], 'staff never see it');
  assert.deepEqual(buttonsOf(lead({}, OWNER, false)), [], 'switch off');
  assert.deepEqual(buttonsOf(leadDetailPage({ lead: LEAD, journey: [], now: NOW, me: OWNER })), [], 'off unless the route says on');
  assert.deepEqual(buttonsOf(lead({}, OWNER, 'yes')), [], 'only a real true');
  for (const phone_e164 of ['966800123456', '447700900123', '9669200123', null]) {
    assert.deepEqual(buttonsOf(lead({ phone_e164 })), [], String(phone_e164));
  }
  // Without the button the Contact card is as before.
  assert.match(lead({}, STAFF), /<dt>Phone<\/dt><dd dir="auto">\+966 50 000 0041<\/dd>/);
  for (const html of [lead(), lead({}, STAFF)]) {
    assert.doesNotMatch(html.split(OWN_SCRIPT).join(''), /<script/i, 'no inline script');
    assert.doesNotMatch(html, /\son[a-z]+=/i, 'no inline handler');
  }
});

test('call page: "Call back" next to the caller of a phone call, for the owner with the switch on and a callable number', () => {
  assert.deepEqual(buttonsOf(call()), [['call', CALL.call_id, 'Call back']]);
  assert.match(call(), /<dt>Caller<\/dt><dd dir="auto">\+966 50 000 0042 <button type="button" class="btn dial" data-dial="call"/);
  assert.deepEqual(buttonsOf(call({}, STAFF)), []);
  assert.deepEqual(buttonsOf(call({}, OWNER, false)), []);
  assert.deepEqual(buttonsOf(callDetailPage({ call: CALL, me: OWNER })), [], 'off unless the route says on');
  assert.deepEqual(buttonsOf(call({ caller_e164: null })), [], 'a hidden number');
  assert.deepEqual(buttonsOf(call({ caller_e164: '971500000044' })), [], 'abroad');
  assert.deepEqual(buttonsOf(call({ kind: 'web', call_id: 'rtc_dialtest1', caller_e164: null })), [], 'a website call');
  assert.deepEqual(buttonsOf(call({ kind: 'web', call_id: 'rtc_dialtest1', caller_e164: '966500000042' })), [], 'a website call, even with digits');
  for (const html of [call(), call({}, STAFF)]) {
    assert.doesNotMatch(html.split(OWN_SCRIPT).join(''), /<script/i);
    assert.doesNotMatch(html, /\son[a-z]+=/i);
  }
});

/**
 * app.js on a page with Call buttons. `answers`: what each fetch resolves to (`{ ok, status, body }`, an Error to throw,
 * or `{ badJson: true }`). The 5 s lock's timer is held, not run, until `fire()`.
 */
function runDialApp({ buttons = [['lead', 'LEAD-20261218-dial0001']], answers = [], words = {} } = {}) {
  const calls = { fetch: [], assign: [], timers: [] };
  const queue = [...answers];
  const heard = {};
  const make = ([kind, id]) => {
    const msg = { hidden: true, textContent: '' };
    const parent = { querySelector: (q) => (q === '[data-dial-msg]' ? msg : null) };
    const btn = {
      hidden: true, disabled: false, listeners: {}, parentNode: parent,
      addEventListener(t, fn) { this.listeners[t] = fn; },
      getAttribute: (k) => ({ 'data-dial': kind, 'data-dial-id': id, ...words })[k] ?? null,
    };
    return { btn, msg };
  };
  const made = buttons.map(make);
  // A field and a box like the other pages' (they answer any query): never taken for a Call button.
  const stray = [{ value: '' }, { hidden: true, addEventListener() { throw new Error('bound a stray element'); }, getAttribute: () => null }];
  vm.runInNewContext(ASSETS.get('/dashboard/app.js').body.toString('utf8'), {
    document: {
      querySelector: () => null,
      querySelectorAll: (q) => (q === '[data-dial]' ? [...made.map((m) => m.btn), ...stray] : []),
      addEventListener(k, fn) { heard[k] = fn; },
    },
    window: { addEventListener() {} },
    navigator: { userAgent: 'test' },
    atob, btoa, setInterval: () => 0, console,
    setTimeout: (fn, ms) => { calls.timers.push({ fn, ms }); return calls.timers.length; },
    fetch: async (url, init) => {
      calls.fetch.push({ url, init: JSON.parse(JSON.stringify(init)) });
      const a = queue.shift();
      if (a instanceof Error) throw a;
      return { ok: a?.ok ?? true, status: a?.status ?? 200, json: async () => { if (a?.badJson) throw new SyntaxError('x'); return a?.body; } };
    },
    location: { origin: 'https://api.example.test', assign: (u) => calls.assign.push(u) },
  }, { filename: 'app.js' });
  const fire = () => { const ts = calls.timers.splice(0); for (const t of ts) t.fn(); };
  /** What day.js does after a save and each minute: new buttons from the server in the place of the old ones. */
  const redraw = () => { made.splice(0, made.length, ...buttons.map(make)); heard['bona:drawn']?.({}); };
  return { calls, made, fire, redraw, click: (i = 0) => made[i].btn.listeners.click({ currentTarget: made[i].btn, preventDefault() {} }) };
}

const DESK = 'https://call.bona-real-estate.com/#call=dial1.eyJ2IjoxfQ.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

test('app.js: the Call buttons show once bound; nothing is asked before a tap', () => {
  const r = runDialApp({ buttons: [['lead', 'LEAD-1'], ['call', 'bona-20261218-101500-aa00b1']] });
  for (const { btn } of r.made) {
    assert.equal(btn.hidden, false);
    assert.equal(typeof btn.listeners.click, 'function');
  }
  assert.deepEqual(r.calls.fetch, []);
  assert.deepEqual(r.calls.assign, []);
});

test('app.js: a tap posts only the id, with the marker, and opens the desk page the server named', async () => {
  const r = runDialApp({ buttons: [['lead', 'LEAD-1'], ['call', 'bona-20261218-101500-aa00b1']], answers: [{ body: { ok: true, url: DESK } }, { body: { ok: true, url: DESK } }] });
  await r.click(0);
  await r.click(1);
  assert.deepEqual(r.calls.fetch.map((f) => [f.url, JSON.parse(f.init.body)]), [
    ['/v1/admin/dial', { lead_id: 'LEAD-1' }], ['/v1/admin/dial', { call_id: 'bona-20261218-101500-aa00b1' }],
  ]);
  for (const f of r.calls.fetch) {
    assert.equal(f.init.method, 'POST');
    assert.equal(f.init.credentials, 'same-origin');
    assert.equal(f.init.headers['X-Bona-Dash'], '1');
    assert.equal(f.init.headers['Content-Type'], 'application/json');
  }
  assert.deepEqual(r.calls.assign, [DESK, DESK]);
});

test('app.js: the button is locked for 5 s after a tap, then works again', async () => {
  const r = runDialApp({ answers: [{ ok: false, status: 429, body: { ok: false, error: 'too_many' } }, { body: { ok: true, url: DESK } }] });
  await r.click();
  assert.equal(r.made[0].btn.disabled, true);
  await r.click();
  assert.equal(r.calls.fetch.length, 1, 'a second tap inside 5 s asks nothing');
  assert.deepEqual(r.calls.timers.map((t) => t.ms), [5000]);
  r.fire();
  assert.equal(r.made[0].btn.disabled, false);
  await r.click();
  assert.equal(r.calls.fetch.length, 2);
  assert.deepEqual(r.calls.assign, [DESK]);
});

test('app.js: a refusal is said in words under the button, and nothing is opened', async () => {
  const cases = [
    [{ ok: false, status: 404, body: { ok: false, error: 'off' } }, 'Calling from the dashboard is off.'],
    [{ ok: false, status: 429, body: { ok: false, error: 'too_many' } }, 'Too many calls. Wait a few minutes.'],
    [{ ok: false, status: 409, body: { ok: false, error: 'no_number' } }, 'No number that Bona’s line can call.'],
    [{ ok: false, status: 404, body: { ok: false, error: 'not_found' } }, 'Could not start the call.'],
    [{ ok: false, status: 403, body: { error: 'owner_only' } }, 'Could not start the call.'],
    [{ ok: false, status: 500, badJson: true }, 'Could not start the call.'],
    [new Error('offline'), 'Could not start the call.'],
    // An answer that is not Bona's desk page with a ticket in its fragment is never followed.
    [{ body: { ok: true, url: 'https://evil.example/' } }, 'Could not start the call.'],
    [{ body: { ok: true, url: 'javascript:alert(1)' } }, 'Could not start the call.'],
    [{ body: { ok: true, url: 'http://call.bona-real-estate.com/#call=dial1.a.b' } }, 'Could not start the call.'],
    [{ body: { ok: true, url: 'https://call.bona-real-estate.com/?call=dial1.a.b' } }, 'Could not start the call.'],
    [{ body: { ok: true } }, 'Could not start the call.'],
  ];
  for (const [answer, words] of cases) {
    const r = runDialApp({ answers: [answer] });
    await r.click();
    assert.deepEqual(r.calls.assign, [], words);
    assert.equal(r.made[0].msg.hidden, false, words);
    assert.equal(r.made[0].msg.textContent, words, JSON.stringify(answer?.body ?? String(answer)));
  }
  // The message is cleared by the next tap.
  const r = runDialApp({ answers: [{ ok: false, status: 404, body: { ok: false, error: 'off' } }, { body: { ok: true, url: DESK } }] });
  await r.click();
  r.fire();
  await r.click();
  assert.equal(r.made[0].msg.hidden, true);
  assert.deepEqual(r.calls.assign, [DESK]);
});

test('app.js: the dial code builds no HTML and never touches storage', () => {
  const src = ASSETS.get('/dashboard/app.js').body.toString('utf8');
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(src, /localStorage|sessionStorage/);
  assert.match(src, /post\('\/v1\/admin\/dial'/);
});

/* ---------------- the Calls page for outbound calls (2026-12-18 design D14, §4.5) ---------------- */

const OUT = { ...CALL, direction: 'outbound', end_reason: 'customer hung up', details: { staff: { name: 'Owner', took_over: false } } };

test('Calls list: an outbound call has its chip and says who was called; an inbound row is as before', () => {
  const out = callRow(OUT, null);
  assert.match(out, /<span class="pl">Phone<\/span><span class="pl">Outbound<\/span>/);
  assert.match(out, /<span class="tel">To …0042<\/span>/);
  assert.match(out, /They hung up/);
  const inbound = callRow(CALL, null);
  assert.doesNotMatch(inbound, /Outbound|To …/);
  assert.match(inbound, /<span class="tel">…0042<\/span>/);
  assert.equal(callRow({ ...CALL, direction: 'inbound' }, null), inbound, 'inbound said or not: the same row');
  assert.match(callsPage({ rows: [{ call: OUT, lead: null }], total: 1, me: OWNER }), /Every call to and from Bona:/);
});

test('Calls list: an outbound call nobody answered says "Not answered", as its page does (PR 179 review r2)', () => {
  for (const end_reason of ['no answer', 'not connected']) {
    assert.match(callRow({ ...OUT, seconds: 38, end_reason }, null), /<span>Not answered<\/span>/, end_reason);
  }
  assert.doesNotMatch(callRow({ ...OUT, seconds: 38 }, null), /Not answered/, 'a talk shows its length');
  assert.doesNotMatch(callRow({ ...CALL, seconds: 38, end_reason: 'no answer' }, null), /Not answered/, 'inbound: as before');
});

test('Call page: an outbound call says "Number called" and "Called by", with the recording as for any answered phone call', () => {
  const html = callDetailPage({ call: OUT, me: OWNER, canDial: true });
  assert.match(html, /<h1>Outbound phone call · /);
  assert.match(html, /<dt>Number called<\/dt><dd dir="auto">\+966 50 000 0042 <button type="button" class="btn dial" data-dial="call" data-dial-id="bona-20261218-101500-aa00b1" hidden>Call again<\/button>/);
  assert.match(html, /<dt>Called by<\/dt><dd dir="auto"><bdi>Owner<\/bdi><\/dd>/);
  assert.doesNotMatch(html, /<dt>Caller<\/dt>|Person on the call/);
  assert.match(html, /<h2>Recording<\/h2>/);
  assert.match(callDetailPage({ call: { ...OUT, details: {} }, me: OWNER }), /<dt>Called by<\/dt><dd dir="auto"><bdi>A team member<\/bdi><\/dd>/);
  assert.match(callDetailPage({ call: { ...OUT, details: { staff: { name: '\u2067المالك' } } }, me: OWNER }), /<dt>Called by<\/dt><dd dir="auto"><bdi>المالك<\/bdi>/, 'direction controls dropped');
  // Inbound: as before.
  const inbound = callDetailPage({ call: { ...CALL, details: { staff: { name: 'Owner', took_over: false } } }, me: OWNER, canDial: true });
  assert.match(inbound, /<h1>Phone call · /);
  assert.match(inbound, /<dt>Caller<\/dt>/);
  assert.match(inbound, /Person on the call<\/dt><dd dir="auto"><bdi>Owner<\/bdi>: answered the call/);
  assert.match(inbound, />Call back<\/button>/);
});

test('reasons an outbound call ends with read as words', () => {
  assert.equal(reasonLabel('no answer'), 'No answer');
  assert.equal(reasonLabel('not connected'), 'Not connected');
  assert.equal(reasonLabel('customer hung up'), 'They hung up');
  assert.equal(reasonLabel('goodbye'), 'Ended with goodbyes', 'the old ones as before');
  assert.equal(reasonLabel('staff hung up'), 'Hung up by us', 'review r1, Claude C3');
  assert.equal(reasonLabel('off'), 'Dialling was off', 'a dial the PC refused at the last check (Part A review r2, Claude N3)');
});

test('Call page: an outbound call nobody answered says "Not answered", not its ring time (review r1, Claude C2)', () => {
  const length = (over) => callDetailPage({ call: { ...OUT, seconds: 38, ...over }, me: OWNER }).match(/<dt>Length<\/dt><dd dir="auto">([^<]*)</)[1];
  assert.equal(length({ end_reason: 'no answer' }), 'Not answered');
  assert.equal(length({ end_reason: 'not connected' }), 'Not answered');
  assert.notEqual(length({ end_reason: 'customer hung up' }), 'Not answered', 'a talk shows its length');
  assert.notEqual(callDetailPage({ call: { ...CALL, seconds: 38, end_reason: 'no answer' }, me: OWNER })
    .match(/<dt>Length<\/dt><dd dir="auto">([^<]*)</)[1], 'Not answered', 'inbound: as before');
});

test('lead page: a landline stored in the domestic form gets the Call button too (review r1, Codex C3)', () => {
  assert.deepEqual(buttonsOf(lead({ phone_e164: '0110000001' })), [['lead', LEAD.lead_id, 'Call']]);
  assert.deepEqual(buttonsOf(lead({ phone_e164: '0180000001' })), [], 'not a landline area');
});

test('app.js: a page may bring its own words for a refusal (the new look, Arabic)', async () => {
  const p = runDialApp({ answers: [{ ok: false, status: 429, body: { error: 'too_many' } }], words: { 'data-w-too_many': 'مكالمات كثيرة', 'data-w-failed': 'تعذّر بدء المكالمة' } });
  await p.click(); assert.equal(p.made[0].msg.textContent, 'مكالمات كثيرة');
  const q = runDialApp({ answers: [new Error('offline')], words: { 'data-w-failed': 'تعذّر بدء المكالمة' } });
  await q.click(); assert.equal(q.made[0].msg.textContent, 'تعذّر بدء المكالمة');
});

test('app.js: in the new look a Call button that was drawn again after a save shows and works', async () => {
  const p = runDialApp({ answers: [{ body: { ok: true, url: DESK } }] });
  p.redraw();
  assert.equal(p.made[0].btn.hidden, false); await p.click();
  assert.equal(p.calls.fetch.length, 1); assert.deepEqual(p.calls.assign, [DESK]);
});
