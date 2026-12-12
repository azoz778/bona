/**
 * The Team page (owner only): who can log in, the numbers that are never a client, and the
 * switches for what the dashboard sends from Bona's WhatsApp — everything (Sending),
 * replies to clients (off until the owner turns them on, design D14), and the AI assistant
 * on WhatsApp (off until the owner turns it on, D14) — then the go-live switches of the
 * full automation (2026-11-27 DESIGN §5.1) and the Ops panel. While the AI service is not
 * answering, or Retell refuses for lack of credit (lib/dana-funds.mjs, 2026-10-05 design R2),
 * a red banner says so at the top. Every write is a form post to /v1/admin/*, like the rest
 * of the dashboard.
 *
 * The assistant has no client-facing name (brain migration, 27 Nov): this page calls it "the
 * AI assistant", and its copy holds on either engine (the Retell agent or the AI service)
 * and with bookings on or off. The Retell funds banner keeps today's Retell wording (credit
 * ran out, top up Retell) for the website chat, which stays on Retell until T28, but here
 * without the name; only the inbox list's one-argument form still draws today's words.
 */
import { esc, fullPhone, dateTime, layout, scrollTable, knownError, messageFor } from './render.mjs';
import { TZ_OFFSET_MS } from './stats.mjs';

export const TEAM_OK = {
  added: 'Added. They can log in with their WhatsApp number now.',
  deactivated: 'Deactivated. They were logged out everywhere.',
  reactivated: 'Reactivated. They can log in again.',
  role: 'Role changed.',
  never_added: 'Added to the never-a-client list.',
  never_removed: 'Removed from the never-a-client list.',
  setting: 'Saved.',
  limit: 'Limit saved. It applies from the next AI answer.',
  stopped: 'Stopped. Every switch on the Stop everything list is off, and the AI assistant answers no chat, chats under test included. Forms, Sending, notes, replies by hand and the jobs on your PC are not changed. Turn things back on one by one below.',
};

const post = (action, label, fields = {}, cls = '') => `<form method="post" action="${esc(action)}" style="display:inline;margin:0 .35rem 0 0">` +
  '<input type="hidden" name="_dash" value="1">' +
  Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('') +
  `<button type="submit"${cls ? ` class="${esc(cls)}"` : ''}>${esc(label)}</button></form>`;

/** The Stop-everything confirm page's names for STOP_ALL_KEYS (lib/team.mjs; a test checks every key has one). */
export const STOP_ALL_LABELS = Object.freeze({
  dana_enabled: 'The AI assistant on WhatsApp, chats under test included', reach_enabled: 'Bona Reach', calendar_booking: 'Viewing bookings',
  web_chat_enabled: 'Website AI chat', ad_data_enabled: 'Lead data to ad platforms', email_replies: 'Email replies',
});

/**
 * The confirm step (owner only, routes.mjs): the switches on its list that are on now and would be turned off, what it
 * does not change, and what it cannot reach yet: the jobs on the owner's PC (Phase 2). `tests` counts the chats under
 * test that still answer because the assistant is off by hand (inbox.countDanaTests; routes.mjs passes 0 otherwise):
 * Stop everything stops them too (team.stopAll marks the switch), so they are listed while the assistant is not.
 */
export function stopAllPage({ me, on = [], tests = 0 }) {
  const list = Array.isArray(on) ? on : [];
  const n = Number.isInteger(tests) && tests > 0 && !list.includes('dana_enabled') ? tests : 0;
  const names = list.map((k) => (Object.hasOwn(STOP_ALL_LABELS, k) ? STOP_ALL_LABELS[k] : k));
  if (n) names.push(`The AI assistant on the ${n} chat${n === 1 ? '' : 's'} under test`);
  const items = names.length
    ? `<p class="sub">This turns off at once:</p><ul>${names.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`
    : '<p class="sub">Nothing on its list is on right now.</p>';
  const body = `<h1>Stop everything?</h1>
${items}
<p class="sub">Not changed: website forms (leads are still saved), Sending, notes to your WhatsApp and the 08:00 summary, the Telegram hand-off, and replies the team sends by hand.</p>
<p class="sub">The jobs on your PC, such as the phone line’s AI and social posts, are not stopped from here yet.</p>
<p class="sub">Afterwards, turn things back on one by one on the Team page.</p>
${post('/v1/admin/stop-all', 'Yes, stop everything', { confirm: 'stop' })} <a href="/dashboard/team">Cancel</a>`;
  return layout({ title: 'Stop everything', active: '/dashboard/team', me, body });
}

/** `dateTime` writes UTC; shifted by Riyadh's fixed +03:00 it reads as the owner's clock. */
const riyadh = (ms) => `${dateTime(ms + TZ_OFFSET_MS)} Riyadh time`;
const isInstant = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * Who last changed a switch (team.changedBy, 2026-12-11), as a sentence to append to its line: " Last changed by Sara,
 * <time>.", " Turned off by Stop everything (Abdulaziz), <time>.", the system's words, or '' when nothing is known.
 */
export function whoLine(info, key = '') {
  if (!info || typeof info !== 'object' || !isInstant(info.at)) return '';
  const when = riyadh(info.at);
  if (info.by === 'system') {
    return key === 'dana_enabled'
      ? ` The system turned the AI assistant off after 3 of its WhatsApp messages failed within 30 minutes, ${when}. Turn it on again once WhatsApp works.`
      : ` Last changed by the system, ${when}.`;
  }
  if (info.by === 'stop-all') return ` Turned off by Stop everything${info.name ? ` (${info.name})` : ''}, ${when}.`;
  if (info.by === 'unknown') return ` Last changed ${when}.`;
  return ` Last changed by ${info.name ?? 'a former team member'}, ${when}.`;
}

/**
 * The red banners, or '' while all is fine. `fundsOut` is when Retell started refusing for
 * lack of credit (ms); `brainOut` is when the AI service stopped answering (the `brain_out`
 * marker, ms). The AI-service banner comes first. `nameless` (the Team page) words the Retell
 * banner without the name, and true on either engine: only the chats still on the Retell
 * agent depend on its credit. Also drawn on the owners' inbox list, where a tapped funds
 * alert lands (render-inbox.mjs), which still passes `fundsOut` alone and so keeps today's
 * words byte for byte.
 */
export function fundsBanner(fundsOut, { brainOut = null, nameless = false } = {}) {
  const brain = isInstant(brainOut)
    ? `<div class="err">The AI service has not answered since ${esc(riyadh(brainOut))}. Until it is back, clients get a line saying the team will reply.</div>`
    : '';
  const at = isInstant(fundsOut) ? esc(riyadh(fundsOut)) : null;
  const retell = at === null ? ''
    : nameless === true
      ? `<div class="err">The AI assistant can’t answer the chats on the Retell agent: Retell credit ran out at ${at}. Top up Retell and it resumes by itself; until then clients get the hand-over line.</div>`
      : `<div class="err">Dana can’t answer: Retell credit ran out at ${at}. Top up Retell and she resumes by herself; until then clients get the hand-over line.</div>`;
  return brain + retell;
}

/**
 * The Ops panel (DESIGN §5.4): counts for the owner only, from the injected `ops()` (index.mjs
 * `opsCounts`, PR-INT): latency, answers, hand-overs and skips, failed and unsure sends, notes,
 * bookings and the AI rows. With nothing to count the panel says so. Every key and value is
 * escaped; a flat object of counts reads as `key n · key n` (`none` when empty), anything deeper
 * as its JSON. A value that cannot be shown (a
 * cycle, a BigInt inside an object, a function, a getter that throws) is a dash, and a result
 * whose keys cannot even be listed is the placeholder, so the counts never break the page.
 */
const json = (v) => {
  try {
    return JSON.stringify(v) ?? '—';
  } catch {
    return '—';
  }
};
/** A flat object of counts or codes (`{ human_recent: 2, hold: 1 }`) reads as words; anything deeper as its JSON. */
const words = (v) => {
  try {
    if (Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return null;
    const keys = Object.keys(v);
    if (!keys.every((k) => ['number', 'string', 'boolean'].includes(typeof v[k]))) return null;
    return keys.length ? keys.map((k) => `${k} ${v[k]}`).join(' · ') : 'none';
  } catch {
    return null;
  }
};
const shown = (v) => {
  if (v === null || v === undefined || typeof v === 'function' || typeof v === 'symbol') return '—';
  return typeof v === 'object' ? (words(v) ?? json(v)) : String(v);
};
/** Each key is read on its own: `Object.entries` would run every getter at once, outside any guard. */
const keysOf = (ops) => {
  try {
    return ops && typeof ops === 'object' && !Array.isArray(ops) ? Object.keys(ops) : [];
  } catch {
    return [];
  }
};
const valueOf = (ops, key) => {
  try {
    return shown(ops[key]);
  } catch {
    return '—';
  }
};

export function opsPanel(ops) {
  const rows = keysOf(ops).map((k) => `<tr><td>${esc(k)}</td><td>${esc(valueOf(ops, k))}</td></tr>`);
  return `<h2 style="margin-top:28px">Ops</h2>
<p class="sub">Counts for you only: answers, hand-overs, notes and bookings. Never a client’s words.</p>
${rows.length ? scrollTable('<th>What</th><th>Count</th>', rows, '') : '<p class="sub">No counts yet.</p>'}`;
}

/**
 * The go-live switches, in the order the go-live runs them. Each: the setting key, its
 * heading, what it does when on and when off, and the button for each state.
 *
 * A row says what is SAVED ("Saved: on."), and words the effect as a condition ("When on,
 * …"). Live code reads every one of them (2026-12-11) except the two mail switches,
 * `email_replies` and `owner_mail_copy`: email is still being built, so those two rows say they
 * do nothing yet, and the section's first line says it too.
 */
const GO_LIVE = [
  {
    key: 'own_inbox', title: 'Every chat on Bona’s number',
    on: 'When on, every one-to-one chat on Bona’s WhatsApp number joins the Bona inbox (the AI assistant answers it while it is on), except the team’s chats and the never list. It works only while Bona’s own number is linked and checked.',
    off: 'When off, a chat joins the Bona inbox only as before: by its Ref code, an ad or a listing number, or by your Move or Add. Turning this off stops new chats joining; chats that joined while it was on stay served.',
    turnOn: 'Turn on for every chat', turnOff: 'Turn off for new chats',
  },
  {
    key: 'owner_as_client', title: 'Test mode: your own chat as a client',
    on: 'When on, your own WhatsApp chat with Bona’s number is treated as a client’s, so you can try the whole flow before clients see it. It works only while Bona’s own number is linked and checked, and stays on until you turn it off.',
    off: 'When off, your own chat with Bona’s number is never treated as a client’s.',
    turnOn: 'Turn test mode on', turnOff: 'Turn test mode off',
  },
  {
    key: 'calendar_booking', title: 'Viewing bookings',
    on: 'When on, the AI assistant can offer free times from Bona’s viewing calendar and book a viewing in the chats it fully serves, once Google Calendar is set up.',
    off: 'When off, the AI assistant passes viewing requests to the team.',
    turnOn: 'Turn bookings on', turnOff: 'Turn bookings off',
  },
  {
    key: 'owner_notes', title: 'Notes to your WhatsApp',
    on: 'When on, notes about new enquiries, hand-overs and bookings, and the daily summary, reach your WhatsApp from Bona’s number while Sending is on.',
    off: 'When off, those notes are dropped, not kept for later.',
    turnOn: 'Turn notes on', turnOff: 'Turn notes off',
  },
  {
    key: 'email_replies', title: 'Email replies',
    on: 'When on, the AI assistant answers enquiry emails to info@bona-real-estate.com, but only once the sender address has been checked.',
    off: 'When off, clients’ email is sorted by its headers and listed for you; no AI reads it.',
    turnOn: 'Turn email replies on', turnOff: 'Turn email replies off',
  },
  {
    key: 'owner_mail_copy', title: 'Platform mail to your Gmail',
    on: 'When on, account and security mail to info@bona-real-estate.com from trusted platforms (Meta, WhatsApp, Google, TikTok and similar) is copied to your Gmail.',
    off: 'When off, platform mail stays in Bona’s mailbox only.',
    turnOn: 'Copy to my Gmail', turnOff: 'Stop the Gmail copy',
  },
  {
    key: 'dana_brain', title: 'AI service for every WhatsApp chat',
    on: 'When on, every WhatsApp chat the AI assistant answers uses Bona’s AI service (OpenAI). Once the privacy page names OpenAI, do not turn this off to stop the assistant: use “Turn the AI assistant off” above.',
    off: 'When off, only the chats the AI assistant fully serves use Bona’s AI service (OpenAI); every other chat still uses the Retell agent. Turn this on only once the privacy page names OpenAI.',
    turnOn: 'Move every chat to OpenAI', turnOff: 'Back to the Retell agent',
  },
];

/**
 * The Bona controls (2026-12-11 design §3), shown under "Website and back office". Unlike the go-live rows these act
 * at once, so each row states the effect, not a saved value.
 */
export const CONTROLS = [
  {
    key: 'web_chat_enabled', title: 'Website AI chat',
    on: 'On. Visitors to the website can chat with the AI assistant, which answers from the published listings using Bona’s AI service (OpenAI).',
    off: 'Off. The website chat answers nobody: a visitor who opens it is asked to write on WhatsApp. No AI cost.',
    turnOn: 'Turn the website chat on', turnOff: 'Turn the website chat off',
  },
  {
    key: 'ad_data_enabled', title: 'Lead data to ad platforms',
    on: 'On. The server tells the ad platforms set up on it, such as Meta, Google Analytics and TikTok, about leads, WhatsApp clicks and how leads progress, only for visitors whose cookie choice allows it, so the ads learn what works.',
    off: 'Off. The server tells no ad platform about leads; what happens while it is off is not sent later. The tags in the website itself are not changed by this switch.',
    turnOn: 'Send lead data again', turnOff: 'Stop sending lead data',
  },
  {
    key: 'telegram_handoff', title: 'Telegram hand-off',
    on: 'On. Each new buyer hand-off also goes to the secretary’s Telegram, without the client’s name or number.',
    off: 'Off. Hand-offs reach you on WhatsApp only.',
    turnOn: 'Turn the Telegram hand-off on', turnOff: 'Turn the Telegram hand-off off',
  },
  {
    key: 'daily_summary', title: 'The 08:00 daily summary',
    on: 'On. Each morning at 08:00 a summary of new enquiries, viewings and chats waiting for a reply comes to your WhatsApp, while Notes is on.',
    off: 'Off. No morning summary; your other notes still come.',
    turnOn: 'Turn the summary on', turnOff: 'Turn the summary off',
  },
];

/**
 * Switches that are on but cannot act, in the owner's words (2026-12-11 design §3). `s` holds booleans read the same
 * fail-closed way as the switches. Reach's needs come from lib/reach/send.mjs (dana_enabled, sending_enabled) and
 * lib/reach/index.mjs (its list note must be sent: owner_notes).
 */
export function controlWarnings(s = {}) {
  const out = [];
  if (s.sending !== true && (s.dana === true || s.notes === true)) {
    out.push('Sending is off, so nothing goes out from Bona’s WhatsApp: AI replies and your notes wait.');
  }
  // Reach does not wait: its next due send finds Sending or the assistant off and pauses Reach itself ('system').
  if (s.reach === true && s.sending !== true) {
    out.push('Bona Reach is on but Sending is off: Reach turns itself off at its next send. Turn Sending on first, or turn Reach on again afterwards.');
  }
  if (s.reach === true && s.notes !== true) {
    out.push('Bona Reach is on but Notes is off: its daily list note is dropped, so Reach never sends, yet it still pays for its AI reads. Turn Notes on, or Reach off.');
  }
  if (s.reach === true && s.dana !== true) {
    out.push('Bona Reach is on but the AI assistant is off: Reach turns itself off at its next send. Turn the assistant on first, or turn Reach on again afterwards.');
  }
  if (s.telegramOn === true && s.telegramReady !== true) out.push('The Telegram hand-off is on but not set up on the server: nothing is sent.');
  if (s.summary === true && s.ownInbox !== true && s.ownerAsClient !== true) {
    out.push('The daily summary is on but runs only while “Every chat on Bona’s number” or test mode is on.');
  }
  return out;
}

/**
 * The AI spend limits (2026-12-11 design §3): `l` is lib/spend-limits.mjs effectiveStops() (the stops in force, the
 * server's env ceilings, the owner's values or null) plus `spentToday` / `spentMonth` (USD, null when unknown) and
 * `webChatBrain` (only a real true: the website chat runs on the AI, so the limits cover it). One form per limit, posted
 * to the owner-only /v1/admin/limits; an empty box is the ceiling.
 */
function limitsSection(l) {
  if (!l || typeof l !== 'object') return '';
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const usd = (v) => (num(v) ? `$${Number.isInteger(v) ? v : v.toFixed(2)}` : 'not known');
  const spent = (v) => (num(v) ? `$${v.toFixed(2)}` : 'not known');
  const row = (key, label, stop, ceiling, set, used, when) => {
    const own = num(set) ? set : null;
    const said = own === null ? `stops at ${usd(stop)} (the server’s ceiling)`
      : own > ceiling ? `stops at ${usd(stop)} (the server’s ceiling; your $${own} is above it)`
        : `stops at ${usd(stop)}; the server’s ceiling is ${usd(ceiling)}`;
    return `<form method="post" action="/v1/admin/limits" class="stack" style="margin-top:10px">
  <input type="hidden" name="_dash" value="1">
  <label for="l-${key}">${esc(`${label}: ${said}. Spent ${when}: ${spent(used)}.`)}</label>
  <input id="l-${key}" name="${key}" inputmode="numeric" maxlength="6" dir="ltr" value="${own === null ? '' : esc(String(own))}" placeholder="${esc(num(ceiling) ? String(ceiling) : '')}">
  <button type="submit">Save</button>
</form>`;
  };
  const web = l.webChatBrain === true;
  return `<h2 style="margin-top:28px">AI spend limits</h2>
<p class="sub">These limits cover the Bona AI: WhatsApp answers, Bona Reach, email sorting, and the website chat when it runs on the AI.${web ? '' : ' The website chat runs on Retell now; this limit does not cover it.'}</p>
<p class="sub">When the AI’s spend reaches a limit, the AI stops until the next day or month (Riyadh time), or until you raise the limit: WhatsApp clients get a holding line and the chat goes to the team${web ? ', and the website chat asks visitors to write on WhatsApp. The website chat stops at half of each limit, so WhatsApp keeps the rest.' : '.'} 0 stops the AI now. The limit is checked before every AI request: one that could pass the limit is not sent, so the AI stops a little before it. A limit can only be lower than the server’s ceiling; leave a box empty to use the ceiling.</p>
${row('brain_day_stop_usd', 'Per day', l.dayStop, l.dayCeiling, l.daySet, l.spentToday, 'today')}
${row('brain_month_stop_usd', 'Per month', l.monthStop, l.monthCeiling, l.monthSet, l.spentMonth, 'this month')}`;
}

/**
 * `switches` maps each go-live key to its state; only a real `true` is on (a missing key is
 * off), the same fail-closed reading as the three switches before it; `controls` does the same
 * for the Bona controls (CONTROLS), and `telegramReady` says whether the server has the Telegram
 * hand-off's env. `who` maps a switch key to team.changedBy's answer (whoLine), and `warnings` lists
 * controlWarnings' lines, drawn in a box at the top. `ops` is the injected `ops()` result, `brainOut` the `brain_out` marker (ms) or null.
 */
export function teamPage({ me, users = [], never = [], sendingEnabled = true, repliesEnabled = false, danaEnabled = false, danaStopped = false, danaConfigured = false, danaTests = 0, reachEnabled = false, reachPaused = false, reachSeen = '', fundsOut = null, brainOut = null, switches = {}, controls = {}, telegramReady = false, who = {}, warnings = [], ops = {}, limits = null, ok = null, error = null }) {
  // Fails closed like the setting itself: only a real `true` from team.repliesEnabled() is on.
  const repliesOn = repliesEnabled === true;
  const danaOn = danaEnabled === true;
  const reachOn = reachEnabled === true;
  const tests = Number.isInteger(danaTests) && danaTests > 0 ? danaTests : 0;
  const whoOf = (k) => esc(whoLine(who && typeof who === 'object' ? who[k] : null, k));
  const flash = knownError(error)
    ? `<div class="err">${esc(messageFor(error))}</div>`
    : (ok && Object.hasOwn(TEAM_OK, ok) ? `<div class="ok">${esc(TEAM_OK[ok])}</div>` : '');

  const people = users.map((u) => {
    const self = me && u.user_id === me.user_id;
    // Same reasoning as `lead.lead_id` in render.mjs: a `user_id` reaches this template
    // as-is, so `/` or `?` inside it must not be able to reshape the form's `action`
    // path or add a query string. `post()` already `esc()`s the attribute; encoding
    // the id first is what keeps it a single, inert path segment.
    const uid = encodeURIComponent(u.user_id);
    const buttons = [];
    if (u.active && !self) buttons.push(post(`/v1/admin/team/${uid}/deactivate`, 'Deactivate'));
    if (!u.active) buttons.push(post(`/v1/admin/team/${uid}/reactivate`, 'Reactivate'));
    if (u.active && !self) {
      const to = u.role === 'owner' ? 'staff' : 'owner';
      buttons.push(post(`/v1/admin/team/${uid}/role`, to === 'owner' ? 'Make owner' : 'Make team', { role: to }));
    }
    return `<tr${u.active ? '' : ' style="opacity:.55"'}><td dir="auto"><bdi>${esc(u.name)}</bdi>${self ? ' <span class="muted">(you)</span>' : ''}</td>` +
      `<td dir="ltr">${esc(fullPhone(u.phone_e164))}</td><td>${u.role === 'owner' ? 'Owner' : 'Team'}</td>` +
      `<td>${u.active ? 'Active' : 'Deactivated'}</td><td>${u.last_login ? esc(dateTime(u.last_login)) : '—'}</td>` +
      `<td class="wrap">${buttons.join('')}</td></tr>`;
  });

  const nevers = never.map((n) => `<tr><td dir="ltr">${esc(fullPhone(n.phone_e164))}</td><td dir="auto">${esc(n.note ?? '')}</td>` +
    `<td>${post('/v1/admin/never/remove', 'Remove', { phone: n.phone_e164 })}</td></tr>`);

  // Each go-live switch reads as on only for a real `true`, like the three above.
  const state = switches && typeof switches === 'object' ? switches : {};
  const goLive = GO_LIVE.map(({ key, title, on, off, turnOn, turnOff }) => {
    const isOn = state[key] === true;
    const pending = key === 'email_replies' || key === 'owner_mail_copy' ? ' Email is being built; this switch does nothing yet.' : '';
    return `<h3 style="margin-top:18px">${esc(title)}</h3>
<p class="sub"><b>${isOn ? 'Saved: on.' : 'Saved: off.'}</b> ${esc(isOn ? on : off)}${esc(pending)}${whoOf(key)}</p>
${post('/v1/admin/settings', isOn ? turnOff : turnOn, { [key]: isOn ? '0' : '1' })}`;
  }).join('\n');

  // The Bona controls, read the same way: only a real `true` is on, a missing key is off.
  const ctl = controls && typeof controls === 'object' ? controls : {};
  const controlRows = CONTROLS.map(({ key, title, on, off, turnOn, turnOff }) => {
    const isOn = ctl[key] === true;
    const unset = key === 'telegram_handoff' && telegramReady !== true
      ? ' It is not set up on the server yet, so nothing is sent either way.' : '';
    return `<h3 style="margin-top:18px">${esc(title)}</h3>
<p class="sub">${esc((isOn ? on : off) + unset)}${whoOf(key)}</p>
${post('/v1/admin/settings', isOn ? turnOff : turnOn, { [key]: isOn ? '0' : '1' })}`;
  }).join('\n');

  const body = `${fundsBanner(fundsOut, { brainOut, nameless: true })}${flash}
${Array.isArray(warnings) && warnings.length ? `<div class="err"><b>Check these</b><ul>${warnings.map((x) => `<li>${esc(String(x))}</li>`).join('')}</ul></div>` : ''}
<p style="margin:10px 0 22px"><a href="/dashboard/team/stop-all" style="display:inline-block;padding:.55rem 1rem;border-radius:8px;background:#b42318;color:#fff;font-weight:600;text-decoration:none">Stop everything</a> <span class="sub">Turns the automatic switches off at once; the next page lists them first.</span></p>
<h2>People</h2>
<p class="sub">Everyone here logs in with a 6-digit code sent to their own WhatsApp from Bona's WhatsApp number, and sees the same dashboard you do. Only owners see this page.</p>
${scrollTable('<th>Name</th><th>WhatsApp</th><th>Role</th><th>Status</th><th>Last login</th><th></th>', people, 'Nobody yet.')}
<form method="post" action="/v1/admin/team" class="stack" style="margin-top:14px">
  <input type="hidden" name="_dash" value="1">
  <b>Add a person</b>
  <label for="t-name">Name</label><input id="t-name" name="name" maxlength="80" required dir="auto">
  <label for="t-phone">WhatsApp number</label><input id="t-phone" name="phone" inputmode="tel" dir="ltr" placeholder="05XXXXXXXX" maxlength="20" required>
  <label for="t-role">Role</label><select id="t-role" name="role"><option value="staff">Team</option><option value="owner">Owner</option></select>
  <button type="submit">Add</button>
</form>

<h2 style="margin-top:28px">Never a client</h2>
<p class="sub">Family, friends, drivers: chats with these numbers are never picked up, stored or shown, whatever they write.</p>
${scrollTable('<th>Number</th><th>Note</th><th></th>', nevers, 'The list is empty.')}
<form method="post" action="/v1/admin/never" class="stack" style="margin-top:14px">
  <input type="hidden" name="_dash" value="1">
  <label for="n-phone">Number</label><input id="n-phone" name="phone" inputmode="tel" dir="ltr" placeholder="05XXXXXXXX" maxlength="20" required>
  <label for="n-note">Note (only you see it)</label><input id="n-note" name="note" maxlength="120" dir="auto">
  <button type="submit">Add to the list</button>
</form>

<h2 style="margin-top:28px">Sending from Bona's WhatsApp</h2>
<p class="sub">${sendingEnabled
    ? "On. The dashboard may send login codes to your team (and, later, replies to clients) from Bona's WhatsApp number."
    : "Off. Nothing is sent from Bona's WhatsApp number except your own login code."}${whoOf('sending_enabled')}</p>
${post('/v1/admin/settings', sendingEnabled ? 'Turn sending off' : 'Turn sending on', { sending_enabled: sendingEnabled ? '0' : '1' })}

<h2 style="margin-top:28px">Replies to clients from the dashboard</h2>
<p class="sub">${repliesOn
    ? "On. Everyone on the team can answer Bona inbox chats from the dashboard; the reply goes from Bona's WhatsApp number (while sending above is on)."
    : 'Off. Nobody can send a client a message from the dashboard yet; the team can still read the inbox, and login codes still go.'}${whoOf('inbox_replies')}</p>
${post('/v1/admin/settings', repliesOn ? 'Turn replies off' : 'Turn replies on', { inbox_replies: repliesOn ? '0' : '1' })}

<h2 style="margin-top:28px">Bona Reach: old TK leads</h2>
<p class="sub">${reachOn
    ? 'On. Saturday to Thursday from 08:30 (at once if you turn it on later, until 17:00), a list of up to 10 old TK leads comes to your WhatsApp: people whose needs fit Bona’s listings, and owners who want to sell or let. Two hours after that list reaches you, Bona’s number sends each of them one message, between 10:30 and 19:30, unless you write #dana reach stop (all of today) or #dana reach skip with their list numbers (for example #dana reach skip 3 7). Nobody is written to twice. Turning it off holds the messages not sent yet; turned on again the same day, the rest of that day’s list goes out.'
    : reachPaused === true
      ? 'Paused by the system for safety (a WhatsApp alert says why). No list is planned and nothing is sent until you turn it on again.'
      : 'Off. No daily list is planned and no old TK lead is written to.'}${whoOf('reach_enabled')}</p>
${post('/v1/admin/settings', reachOn ? 'Turn Bona Reach off' : 'Turn Bona Reach on', { reach_enabled: reachOn ? '0' : '1', reach_seen: typeof reachSeen === 'string' ? reachSeen : '' })}
<p class="sub">A dry run (#dana reach dry) reads leads’ needs with the AI, so it costs a little even while Reach is off.</p>

<h2 style="margin-top:28px">The AI assistant on WhatsApp</h2>
<p class="sub">${danaOn
    ? 'On. The AI assistant answers Bona inbox chats when nobody on the team has replied for 24 hours. It says it is an AI assistant, quotes only published prices, and hands the chat to the team when a client asks for a person. Turn it off for one chat from that chat’s page.'
    : danaStopped === true
      ? 'Off. The AI assistant answers nobody on WhatsApp, chats under test included, until you turn it on here.'
      : `Off. The AI assistant answers nobody on WhatsApp${tests > 0 ? `, except ${tests} chat${tests === 1 ? '' : 's'} under test` : ''}. To try it on one chat first, open that chat and use its “test on this chat” button.`}${danaConfigured ? '' : ' The AI assistant is not set up for WhatsApp yet, so nothing would be sent either way.'}${whoOf('dana_enabled')}</p>
${post('/v1/admin/settings', danaOn ? 'Turn the AI assistant off' : 'Turn the AI assistant on', { dana_enabled: danaOn ? '0' : '1' })}

<h2 style="margin-top:28px">Website and back office</h2>
<p class="sub">Each of these acts at once.</p>
${controlRows}

${limitsSection(limits)}

<h2 style="margin-top:28px">Go-live switches</h2>
<p class="sub">These switches act at once. Email replies and Platform mail to your Gmail do nothing yet: email is being built.</p>
${goLive}

${opsPanel(ops)}`;
  return layout({ title: 'Team', active: '/dashboard/team', me, body: `<h1>Team</h1>${body}` });
}
