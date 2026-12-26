/**
 * The Calls page (docs/superpowers/plans/2026-12-13-bona-calls-page.md): every Bona call, phone line and website, in
 * one list; one call with its recording, transcript, summary, caller, lead and the homes asked about. Every member of
 * the team sees it (owner, 13 Dec 2026); deleting is the owner's. Arabic and English text is shown with dir="auto".
 * Times are Jeddah time.
 */
import { esc, layout, maskPhone, fullPhone, postButton, dialButton, mayDial } from './render.mjs';
import { westernDigits } from '../phone.mjs';

export const RIYADH_MS = 3 * 3_600_000;
export const CALLS_PAGE = 50;
const SHOW_LABEL = [['all', 'All'], ['ai', 'AI answered'], ['person', 'Person answered'], ['missed', 'Missed'], ['out', 'Outbound'], ['phone', 'Phone line'], ['web', 'Website']];

/** `2026-12-13 18:20` in Jeddah time, or '—'. */
export function jeddahTime(ts) {
  const t = Number(ts);
  if (ts === null || ts === undefined || !Number.isFinite(t)) return '—';
  return new Date(t + RIYADH_MS).toISOString().replace('T', ' ').slice(0, 16);
}

/** `2 min 05 s`, `45 s`. */
export function duration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

const REASON = {
  goodbye: 'Ended with goodbyes', 'caller hung up': 'Caller hung up', 'time limit': 'Time limit', cap: 'Daily cap',
  'owner took over': 'Owner took over', limit: 'Time limit', 'service restart': 'Line restarted', failed: 'Failed', missed: 'Missed',
  silence: 'Silent caller', visitor: 'Visitor ended it', closed: 'Connection closed', abandoned: 'Page left open',
  shutdown: 'Server restart', tamper: 'Stopped (bad data)', sideband_failed: 'Could not connect',
  // A call Bona placed (the Call button, 2026-12-18): the reasons only an outgoing call ends with.
  'no answer': 'No answer', 'not connected': 'Not connected', 'customer hung up': 'They hung up',
  // A call the owner ends from Bona's phone page (also a desk-answered call): review r1, Claude C3.
  'staff hung up': 'Hung up by us',
  // A dial the PC refused at its last check, after the switch or a pause file changed (Part A review r2, Claude N3).
  off: 'Dialling was off',
  // The line's program was killed in the call; the record was made from its files at the next start (26 Dec 2026).
  'line restarted': 'Cut off: the line restarted',
  // The line picked the call up, could not confirm it and hung up on the caller; or its AI failed in the call.
  'answer failed': 'Cut off when we answered: nobody spoke', 'model session lost': 'Cut off: the AI lost its connection', 'model failed': 'Cut off: the AI failed',
  'owner hung up': 'Owner hung up',
};
export const reasonLabel = (r) => REASON[r] ?? (r ? String(r) : '—');
/** Every way a call can end that has a word of its own (the new look has them in two languages: day/call-words.mjs). */
export const REASON_CODES = Object.freeze(Object.keys(REASON));

/** An outgoing call that never reached the person: its seconds are the ring time, not a talk (review r1, Claude C2). */
const UNANSWERED_OUT = new Set(['no answer', 'not connected']);
/** Missed (inbound), or an outgoing call that never reached the person: the list row and the call page say the same. */
export const notAnswered = (call) => Boolean(call.missed) || (isOutbound(call) && UNANSWERED_OUT.has(call.end_reason));

const KIND = { phone: 'Phone', web: 'Website' };
const AUDIO_NOTE = {
  declined: 'The caller declined recording: no recording is kept.',
  expired: 'No recording: its keep time has ended (two years from the call), so none is kept.',
  missing: 'No recording: the line could not record this call.',
  failed: 'No recording: it could not be made.',
  no_notice: 'No recording: the caller could not be told that calls are recorded, so nothing was recorded.',
  none: '',
  ok: 'The recording is on its way from the phone line (it usually arrives within a few minutes).',
  pending: 'The recording is on its way from the phone line (it usually arrives within a few minutes).',
};

/** Why a call has no recording, for the list: only what somebody decided, or the notice that could not be played. */
const AUDIO_TAG = { declined: 'Declined recording', no_notice: 'Not recorded' };

/**
 * "Person on the call": the name, then how. The name sits in its own <bdi>: inside the field's `dir="auto"` an
 * Arabic name would otherwise turn the whole English line right-to-left ("answered the call :المالك"). The <bdi>
 * keeps the name's own direction and is skipped when the line's direction is chosen, so the line stays
 * left-to-right: name, then ":", then the action. Invisible direction controls (embeddings, overrides, isolates:
 * U+202A-202E, U+2066-2069) are dropped from the name first: an unmatched isolate in it would pair with the <bdi>'s
 * own end and pull the action out of order (review r1 C1). Display only; the stored name is unchanged.
 */
const BIDI_CONTROLS = /[‪-‮⁦-⁩]/g;
/** The name of the person on a call without those controls; '' when the record has none. */
export const staffName = (staff) => String(staff?.name ?? '').replace(BIDI_CONTROLS, '').trim();
export const personOnCall = (staff) => `<bdi>${esc(staffName(staff) || 'A team member')}</bdi>: ${staff?.took_over ? 'took over from the AI' : 'answered the call'}`;
/** "Called by" on a call Bona placed: the name only, in its <bdi>, with the same controls dropped. */
export const calledBy = (staff) => `<bdi>${esc(staffName(staff) || 'A team member')}</bdi>`;
/** A call Bona placed (the Call button): the record said so exactly (lib/calls.mjs). Every other call is to Bona. */
export const isOutbound = (call) => call?.direction === 'outbound';

/** The lead a call shows, as the viewer may see it: `{ lead_id, name }` or null. */
const leadCell = (lead) => (lead
  ? `<a href="/dashboard/leads/${encodeURIComponent(lead.lead_id)}"><span dir="auto">${esc(lead.name || 'Unnamed lead')}</span></a>`
  : '<span class="muted">—</span>');

/** A digit: ASCII, Arabic-Indic (٠-٩) or Extended Arabic-Indic (۰-۹) (lib/webcall.mjs DIGIT). */
const DIGIT = '[0-9\\u0660-\\u0669\\u06F0-\\u06F9]';
/** Nine or more digits, maybe split by spaces or hyphens: a phone number (a Saudi one has 9 to 12), not a price. */
const PHONE_RUN = new RegExp(`\\+?${DIGIT}(?:[\\s-]*${DIGIT}){8,}`, 'g');

/**
 * A list preview: a phone number in it shows only its last four digits, like the caller column (Codex r1 C7; r2 C5:
 * Arabic-Indic digits and hyphens too).
 */
export function maskNumbers(s) {
  return String(s ?? '').replace(PHONE_RUN, (m) => `…${westernDigits(m).replace(/\D/g, '').slice(-4)}`);
}

function firstWords(s, n = 120) {
  const t = maskNumbers(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** Who took a call to Bona, or who placed ours, for the list; '' when nobody took it (`answered` and `staff_name`: lib/calls.mjs). */
const whoTook = (call) => {
  const person = calledBy({ name: call.staff_name });
  if (isOutbound(call)) return call.staff_name ? `Called by ${person}` : '';
  return { ai: 'Answered by the AI', person: `Answered by ${person}`, both: `Answered by the AI, then ${person}` }[call.answered] ?? '';
};

/** One row of the list. `lead` is the lead the viewer may open, or null; undefined leaves the lead out (the lead page). */
export function callRow(call, lead) {
  const href = `/dashboard/calls/${encodeURIComponent(call.call_id)}`;
  const out = isOutbound(call);
  const number = call.caller_e164 ? maskPhone(call.caller_e164) : 'Hidden number';
  const took = whoTook(call);
  const who = call.kind === 'web' ? 'Website visitor' : out ? `To ${number}` : number;
  const tags = [
    `<span class="pl">${esc(KIND[call.kind] ?? call.kind)}</span>`,
    out ? '<span class="pl">Outbound</span>' : '',
    call.missed ? '<span class="pl hot">Missed</span>' : '',
    call.has_audio ? '<span class="pl gold">Recording</span>' : AUDIO_TAG[call.audio_status] ? `<span class="pl">${esc(AUDIO_TAG[call.audio_status])}</span>` : '',
  ].join('');
  return `<div class="lr">
  <span class="av2" aria-hidden="true"><span>${call.kind === 'web' ? 'W' : call.missed ? '!' : 'P'}</span></span>
  <div>
    <div class="l1"><span class="nm"><a href="${esc(href)}">${esc(jeddahTime(call.started))}</a></span>${tags}</div>
    <div class="l2"><span class="tel">${esc(who)}</span><span>·</span><span>${esc(notAnswered(call) ? 'Not answered' : duration(call.seconds))}</span>${took ? `<span>·</span><span>${took}</span>` : ''}<span>·</span><span>${esc(reasonLabel(call.end_reason))}</span>${lead === undefined ? '' : `<span>·</span><span>Lead: ${leadCell(lead)}</span>`}</div>
    ${call.summary && !call.missed ? `<div class="l2"><span dir="auto">${esc(firstWords(call.summary))}</span></div>` : ''}
  </div>
  <div class="acts"><a class="ib" href="${esc(href)}" aria-label="Open call"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none"/></svg></a></div>
</div>`;
}

/** The list: `rows` are `{ call, lead }`, newest first; `q` what was searched for, '' for no search. */
export function callsPage({ rows = [], show = 'all', q = '', page = 1, total = 0, me = null, ok = null, left = 0 }) {
  /** The list's address: a link changes one of the three and keeps the others; another filter or search starts at its first page. */
  const address = (o) => {
    const to = { show, q, page: 1, ...o };
    const sp = new URLSearchParams({ ...(to.show === 'all' ? {} : { show: to.show }), ...(to.q ? { q: to.q } : {}), ...(to.page > 1 ? { page: to.page } : {}) });
    return `/dashboard/calls${sp.size ? `?${sp}` : ''}`;
  };
  const seg = SHOW_LABEL.map(([k, label]) => `<a${show === k ? ' class="on"' : ''} href="${esc(address({ show: k }))}">${esc(label)}</a>`).join('');
  const find = `<form class="row" role="search" method="get" action="/dashboard/calls" style="margin:0 0 14px">${show === 'all' ? '' : `<input type="hidden" name="show" value="${esc(show)}">`}
  <div style="flex:1 1 200px"><label for="c-q">Search</label><input id="c-q" type="search" name="q" value="${esc(q)}" maxlength="100" placeholder="Name, number or words of the call" dir="auto" style="width:100%"></div>
  <button type="submit">Search</button>${q ? `<a class="btn" href="${esc(address({ q: '' }))}">Clear</a>` : ''}
</form>`;
  const pages = Math.max(1, Math.ceil(total / CALLS_PAGE));
  const qs = (n) => address({ page: n });
  const nav = pages > 1 ? `<p class="sub">${page > 1 ? `<a href="${esc(qs(page - 1))}">Newer</a> · ` : ''}Page ${page} of ${pages}${page < pages ? ` · <a href="${esc(qs(page + 1))}">Older</a>` : ''}</p>` : '';
  const n = Math.max(0, Math.trunc(Number(left) || 0));
  const banner = ok !== 'deleted' ? ''
    : n ? `<div class="ok">Deleted: the calls are gone. ${n} recording${n === 1 ? '' : 's'} could not be removed from the server yet: nobody can open ${n === 1 ? 'it' : 'them'}, and the server tries again each day.</div>`
      : '<div class="ok">Deleted: the calls and their recordings are gone.</div>';
  return layout({
    title: 'Calls',
    subtitle: `${total} call${total === 1 ? '' : 's'}${q ? ' found' : ''} · Jeddah time`,
    active: '/dashboard/calls',
    actions: `<div class="seg" style="flex-wrap:wrap">${seg}</div>`,
    me,
    body: `${banner}
<p class="sub">Every call to and from Bona: the phone line (with its recording, unless the caller declined), the calls you place with the Call button, and the website's "Talk to our AI" calls (text only). Recordings are kept for two years from the call.</p>
${find}
${rows.length ? `<div class="card">${rows.map(({ call, lead }) => callRow(call, lead)).join('')}</div>` : `<p class="muted">${q ? 'No calls match this search.' : 'No calls yet.'}</p>`}
${nav}`,
  });
}

function turnsHtml(turns, kind) {
  if (!turns?.length) return '<p class="muted">No transcript.</p>';
  const caller = kind === 'web' ? 'Visitor' : 'Caller';
  return `<ol class="timeline">${turns.map((t) => `<li><div class="when">${esc(t.role === 'assistant' ? 'Bona AI' : caller)}${Number.isFinite(t.t) ? ` · ${esc(duration(t.t))}` : ''}</div><div class="what" dir="auto">${esc(t.text)}</div></li>`).join('')}</ol>`;
}

const DETAIL_LABEL = [['name', 'Name'], ['need', 'Wants'], ['property_type', 'Type'], ['area', 'Area'], ['budget', 'Budget'],
  ['timing', 'Timing'], ['viewing_times', 'Viewing times (to confirm)'], ['callback_number', 'Call back on'], ['notes', 'Notes']];

/**
 * One call. `lead` is the lead the viewer may open (or null); `homes` the listings asked about or found
 * (`{ id, title, url }`, url may be null). `canDial`: the route's word that calling is on (the Call button, D14); the
 * owner then gets "Call back" next to a phone call's caller when Bona's line may call that number.
 */
export function callDetailPage({ call, lead = null, homes = [], me = null, error = null, canDial = false }) {
  const owner = me?.role === 'owner';
  const field = (k, v) => `<dt>${esc(k)}</dt><dd dir="auto">${v}</dd>`;
  const plain = (v) => esc(v ?? '—');
  const id = encodeURIComponent(call.call_id);
  const out = isOutbound(call);
  const caller = call.kind === 'web' ? 'Website visitor' : call.caller_e164 ? fullPhone(call.caller_e164) : 'Hidden number';
  const dial = call.kind === 'phone' && mayDial(me, canDial, call.caller_e164) ? ` ${dialButton('call', call.call_id, out ? 'Call again' : 'Call back')}` : '';
  const details = call.details ?? {};
  const saved = DETAIL_LABEL.filter(([k]) => details[k]).map(([k, label]) => field(label, plain(details[k]))).join('');
  const audio = call.has_audio
    ? `<audio controls preload="none" src="/dashboard/calls/${id}/audio" style="width:100%"></audio>`
    : AUDIO_NOTE[call.audio_status] ? `<p class="muted">${esc(AUDIO_NOTE[call.audio_status])}</p>` : '';
  const homesHtml = homes.length
    ? `<ul>${homes.map((h) => `<li>${h.url ? `<a href="${esc(h.url)}" rel="noreferrer" target="_blank">${esc(h.id)}</a>` : esc(h.id)}${h.title ? ` · <span dir="auto">${esc(h.title)}</span>` : ''}</li>`).join('')}</ul>`
    : '<p class="muted">None.</p>';
  const del = owner ? `<h2>Delete</h2>
<p class="sub">For a deletion request. This cannot be undone.</p>
<div class="acts" style="flex-wrap:wrap">${postButton(`/v1/admin/calls/${id}/delete`, 'Delete this call', { scope: 'call' })}${
  call.caller_e164 || call.lead_id ? postButton(`/v1/admin/calls/${id}/delete`, 'Delete every call from this person', { scope: 'caller' }) : ''}</div>
<p class="sub">Calls from a hidden number are never in “every call from this person”: open each one and delete it on its own page.</p>${
  lead ? '\n<p class="sub">Only calls are deleted here: the saved client stays, with their name, number and wishes.</p>' : ''}` : '';
  return layout({
    title: `Call ${jeddahTime(call.started)}`,
    active: '/dashboard/calls',
    me,
    body: `<h1>${out ? 'Outbound phone' : esc(KIND[call.kind] ?? 'Call')} call · ${esc(jeddahTime(call.started))}</h1>
<p class="sub">${esc(call.call_id)} · Jeddah time</p>
${error ? '<div class="err">That did not work. Try again.</div>' : ''}
<div class="grid">
  <div class="card"><h3>Call</h3><dl class="fields">
    ${field(out ? 'Number called' : 'Caller', `${plain(caller)}${dial}`)}
    ${field('Lead', leadCell(lead))}
    ${field('Length', plain(notAnswered(call) ? 'Not answered' : duration(call.seconds)))}
    ${field('How it ended', plain(reasonLabel(call.end_reason)))}
    ${field('Language', plain(call.language))}
    ${call.page ? field('Page', plain(call.page)) : ''}
    ${details.paused ? field('Line', 'Paused at the time') : ''}
    ${out ? field('Called by', calledBy(details.staff)) : details.staff ? field('Person on the call', personOnCall(details.staff)) : ''}
  </dl></div>
  <div class="card"><h3>Saved by the AI</h3>${call.kind === 'web'
    ? (details.lead_saved ? `<p>Saved as a lead${lead ? `: ${leadCell(lead)}` : ' (open it from Leads).'}</p>` : '<p class="muted">Nothing saved.</p>')
    : saved ? `<dl class="fields">${saved}</dl>` : '<p class="muted">Nothing saved.</p>'}</div>
</div>

<h2>Summary</h2>
<div class="card"><p dir="auto" style="white-space:pre-wrap;margin:0">${esc(call.summary || '—')}</p></div>

${call.kind === 'phone' && !call.missed ? `<h2>Recording</h2>\n<div class="card">${audio || '<p class="muted">No recording.</p>'}</div>` : ''}

<h2>Homes asked about</h2>
<div class="card">${homesHtml}</div>

<h2>Transcript</h2>
<div class="card">${turnsHtml(call.turns, call.kind)}</div>
${del}
<p><a href="/dashboard/calls">Back to all calls</a></p>`,
  });
}

/** The lead page's calls panel: `calls` from lib/calls.mjs forLead. */
export function leadCallsPanel(calls = []) {
  if (!calls.length) return '';
  return `<h2>Calls</h2>
<div class="card">${calls.map((c) => callRow(c, undefined)).join('')}</div>`;
}
