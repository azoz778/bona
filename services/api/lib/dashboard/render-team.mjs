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
 * Since 2026-12-13 (Team page v2) the page is four tabs, each its own server-drawn page:
 * People, Switches, Money (the AI spend limits) and Stats (the Ops table); the banners, the
 * flash and Stop everything are on every tab. The Retell banner is drawn only while some chat
 * still uses Retell (routes.mjs retellInUse decides; fundsBanner is unchanged).
 *
 * The assistant has no client-facing name (brain migration, 27 Nov): this page calls it "the
 * AI assistant", and its copy holds on either engine (the Retell agent or the AI service)
 * and with bookings on or off. The Retell funds banner keeps today's Retell wording (credit
 * ran out, top up Retell) for the website chat, which stays on Retell until T28, but here
 * without the name; only the inbox list's one-argument form still draws today's words.
 */
import { esc, fullPhone, dateTime, layout, scrollTable, knownError, messageFor, passkeyList } from './render.mjs';
import { TZ_OFFSET_MS } from './stats.mjs';
import { peopleSignin, signinsTab } from './render-signin.mjs';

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
  passkey_added: 'Face ID is set up on this device.',
  passkey_removed: 'Removed.',
  // Sign-in (2026-12-13 easy-staff-sign-in design §4, §8).
  signin_emails: 'Sign-in emails saved.',
  signed_out_all: 'Signed out on every device.',
  identity_removed: 'Removed.',
};

const post = (action, label, fields = {}, cls = '') => `<form method="post" action="${esc(action)}" style="display:inline;margin:0 .35rem 0 0">` +
  '<input type="hidden" name="_dash" value="1">' +
  Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('') +
  `<button type="submit"${cls ? ` class="${esc(cls)}"` : ''}>${esc(label)}</button></form>`;

/** The Stop-everything confirm page's names for STOP_ALL_KEYS (lib/team.mjs; a test checks every key has one). */
export const STOP_ALL_LABELS = Object.freeze({
  dana_enabled: 'The AI assistant on WhatsApp, chats under test included', reach_enabled: 'Bona Reach', calendar_booking: 'Viewing bookings',
  web_chat_enabled: 'Website AI chat', ad_data_enabled: 'Lead data to ad platforms', email_replies: 'Email replies',
  mcp_writes: 'Claude app: changes to leads', mcp_sends: 'Claude app: WhatsApp messages to clients',
  phone_dial: 'Calls from the dashboard (the Call buttons)',
});

/**
 * The confirm step (owner only, routes.mjs): the switches on its list that are on now and would be turned off, what it
 * does not change, and what it cannot reach yet: the jobs on the owner's PC (Phase 2). `tests` counts the chats under
 * test that still answer because the assistant is off by hand (inbox.countDanaTests; routes.mjs passes 0 otherwise):
 * Stop everything stops them too (team.stopAll marks the switch), so they are listed while the assistant is not.
 * `off` lists the switches on the list that are already off (the assistant only when a person turned it off).
 */
export function stopAllPage({ me, on = [], off = [], tests = 0 }) {
  const list = Array.isArray(on) ? on : [];
  const n = Number.isInteger(tests) && tests > 0 && !list.includes('dana_enabled') ? tests : 0;
  const names = list.map((k) => (Object.hasOwn(STOP_ALL_LABELS, k) ? STOP_ALL_LABELS[k] : k));
  if (n) names.push(`The AI assistant on the ${n} chat${n === 1 ? '' : 's'} under test`);
  const items = names.length
    ? `<p class="sub">This turns off at once:</p><ul>${names.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`
    : '<p class="sub">Nothing on its list is on right now.</p>';
  // Already off (by a person, the system or its default): named, so the page does not read as if nothing happens.
  // The POST still marks the assistant.
  const offList = (Array.isArray(off) ? off : []).filter((k) => typeof k === 'string');
  const offNames = offList.map((k) => (Object.hasOwn(STOP_ALL_LABELS, k) ? STOP_ALL_LABELS[k] : k));
  const already = offNames.length
    ? `<p class="sub">Already off: ${esc(offNames.join(', '))}.${offList.includes('dana_enabled') ? ' Stop everything still locks the AI assistant, so chats under test stay silent.' : ''}</p>\n`
    : '';
  const body = `${items}
${already}<p class="sub">Not changed: website forms (leads are still saved), Sending, notes to your WhatsApp and the 08:00 summary, the Telegram hand-off, and replies the team sends by hand.</p>
<p class="sub">Not stopped from here: the other jobs on your PC. That is the social posts (Instagram, Facebook, TikTok, LinkedIn), listing intake, the Sellbird cold emails, the call alert to you and the phone line’s AI. Turn the four social posts, listing intake, the Sellbird cold emails and the call alert off one by one on the Team page, under “On your PC”; the phone line’s AI cannot be switched from the dashboard yet.</p>
<p class="sub">Afterwards, turn things back on one by one on the Team page.</p>
${post('/v1/admin/stop-all', 'Yes, stop everything', { confirm: 'stop' })} <a href="/dashboard/team/switches">Cancel</a>`;
  // The bar's title is the page's one title (P1 2026-12-13): no second <h1> in the body.
  return layout({ title: 'Stop everything?', active: '/dashboard/team', me, body });
}

/**
 * What the PC mirror last confirmed for one key (team.pcStatuses), as the line under its row: the time is the owner's clock.
 * 'stale' (no report for more than 5 minutes) names the day too: that report may be days old.
 */
export function pcLine(status) {
  const known = status && typeof status === 'object' ? status : {};
  const clock = isInstant(known.at) ? new Date(known.at + TZ_OFFSET_MS).toISOString().slice(11, 16) : null;
  let line = 'PC not confirmed yet';
  if (known.state === 'confirmed' && clock) line = `PC confirmed at ${clock}`;
  else if (known.state === 'waiting') line = 'waiting for the PC';
  else if (known.state === 'stale' && clock) {
    const since = dateTime(known.at + TZ_OFFSET_MS);
    line = known.waiting === true ? `waiting for the PC; no report since ${since}` : `PC last confirmed ${since}; no report since`;
  }
  return known.localOff === true ? `${line}; also stopped on the PC (local file)` : line;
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

/** The Team page's group for the jobs on the owner's PC. */
const PC_GROUP = 'On your PC';
/**
 * Every Team-page switch (2026-12-13 spec §1.2), in the Switches tab's order: its group, its name, one short line per
 * state that says what happens now (the row), and the long text per state (under "more"; today's texts, moved without
 * their leading "On." / "Off.", since the toggle is the state). `big` marks the four that ask first (§1.3): their
 * toggle opens /dashboard/team/confirm. The AI assistant's and Bona Reach's special states (stopped, chats under test,
 * not set up, paused by the system) are worded in switchRows below. Live code reads every switch except the two mail
 * ones: email is still being built, so they say they do nothing yet.
 */
export const SWITCH_ROWS = Object.freeze([
  {
    group: 'WhatsApp', key: 'sending_enabled', title: 'Sending', big: true,
    on: 'Bona’s WhatsApp number may send codes, notes and replies.',
    off: 'Nothing goes out from Bona’s WhatsApp except your own login code.',
    more: {
      on: "The dashboard may send login codes to your team (and, later, replies to clients) from Bona's WhatsApp number.",
      off: "Nothing is sent from Bona's WhatsApp number except your own login code.",
    },
  },
  {
    group: 'WhatsApp', key: 'dana_enabled', title: 'The AI assistant', big: true,
    on: 'Answers Bona inbox chats nobody on the team has replied to for 24 h.',
    off: 'Answers nobody on WhatsApp.',
    more: {
      on: 'The AI assistant answers Bona inbox chats when nobody on the team has replied for 24 hours. It says it is an AI assistant, quotes only published prices, and hands the chat to the team when a client asks for a person. Turn it off for one chat from that chat’s page.',
      off: 'The AI assistant answers nobody on WhatsApp. To try it on one chat first, open that chat and use its “test on this chat” button.',
    },
  },
  {
    group: 'WhatsApp', key: 'inbox_replies', title: 'Replies from the dashboard',
    on: 'The team can answer Bona inbox chats from the dashboard.',
    off: 'Nobody can message a client from the dashboard.',
    more: {
      on: "Everyone on the team can answer Bona inbox chats from the dashboard; the reply goes from Bona's WhatsApp number (while sending above is on).",
      off: 'Nobody can send a client a message from the dashboard yet; the team can still read the inbox, and login codes still go.',
    },
  },
  {
    group: 'WhatsApp', key: 'inbox_attach', title: 'Photos, files and voice notes in a chat',
    on: 'The team can send photos, files and voice notes from a chat.',
    off: 'The team can send text only from a chat.',
    more: {
      on: 'A chat gets Attach and Voice note buttons. The files go from Bona’s WhatsApp number like a reply, up to 25 MB each, and stay on Bona’s server as long as the chat does. It needs “Replies from the dashboard” and Sending on.',
      off: 'Chats have no Attach or Voice note button; nothing but text goes out from the dashboard.',
    },
  },
  {
    group: 'WhatsApp', key: 'inbox_picker', title: 'Send a property from a chat',
    on: 'The team can send a property’s PDF or link from a chat.',
    off: 'No Properties button in a chat.',
    more: {
      on: 'A chat gets a Properties button: pick a listing and send the client its brochure PDF or its web page link. It needs “Replies from the dashboard” and Sending on.',
      off: 'Chats have no Properties button.',
    },
  },
  {
    group: 'WhatsApp', key: 'bot_brochure_ask', title: 'The AI sends a brochure only when asked',
    on: 'The AI sends a brochure only when asked, once per home.',
    off: 'The AI decides itself when to send a brochure, one PDF a day.',
    more: {
      on: 'The AI assistant sends a home’s brochure PDF only when the client’s message asks for it, and never the same home twice in one chat (it gives the link instead). What the team already sent counts too.',
      off: 'The AI assistant decides by itself when to send a brochure, at most one PDF per chat per day, as before.',
    },
  },
  {
    group: 'WhatsApp', key: 'own_inbox', title: 'Every chat on Bona’s number',
    on: 'Every one-to-one chat on Bona’s number joins the Bona inbox.',
    off: 'Only chats with a Ref code, an ad, a listing or your Move join.',
    more: {
      on: 'When on, every one-to-one chat on Bona’s WhatsApp number joins the Bona inbox (the AI assistant answers it while it is on), except the team’s chats and the never list. It works only while Bona’s own number is linked and checked.',
      off: 'When off, a chat joins the Bona inbox only as before: by its Ref code, an ad or a listing number, or by your Move or Add. Turning this off stops new chats joining; chats that joined while it was on stay served.',
    },
  },
  {
    group: 'WhatsApp', key: 'owner_as_client', title: 'Test mode: your own chat as a client',
    on: 'Your own chat with Bona’s number is treated as a client’s.',
    off: 'Your own chat with Bona’s number is never a client’s.',
    more: {
      on: 'When on, your own WhatsApp chat with Bona’s number is treated as a client’s, so you can try the whole flow before clients see it. It works only while Bona’s own number is linked and checked, and stays on until you turn it off.',
      off: 'When off, your own chat with Bona’s number is never treated as a client’s.',
    },
  },
  {
    group: 'WhatsApp', key: 'calendar_booking', title: 'Viewing bookings',
    on: 'The AI assistant can book viewings on Bona’s calendar.',
    off: 'The AI assistant passes viewing requests to the team.',
    more: {
      on: 'When on, the AI assistant can offer free times from Bona’s viewing calendar and book a viewing in the chats it fully serves, once Google Calendar is set up.',
      off: 'When off, the AI assistant passes viewing requests to the team.',
    },
  },
  {
    group: 'WhatsApp', key: 'owner_notes', title: 'Notes to your WhatsApp',
    on: 'Notes on enquiries, hand-overs and bookings reach your WhatsApp.',
    off: 'Notes to your WhatsApp are dropped, not kept for later.',
    more: {
      on: 'When on, notes about new enquiries, hand-overs and bookings, and the daily summary, reach your WhatsApp from Bona’s number while Sending is on.',
      off: 'When off, those notes are dropped, not kept for later.',
    },
  },
  {
    group: 'WhatsApp', key: 'dana_brain', title: 'AI service for every WhatsApp chat',
    on: 'Every chat uses Bona’s AI service (OpenAI).',
    off: 'Some chats still use the old Retell agent.',
    more: {
      on: 'When on, every WhatsApp chat the AI assistant answers uses Bona’s AI service (OpenAI). Once the privacy page names OpenAI, do not turn this off to stop the assistant: use “Turn the AI assistant off” above.',
      off: 'When off, only the chats the AI assistant fully serves use Bona’s AI service (OpenAI); every other chat still uses the Retell agent. Turn this on only once the privacy page names OpenAI.',
    },
  },
  {
    group: 'Website and ads', key: 'web_chat_enabled', title: 'Website AI chat', big: true,
    on: 'Website visitors can chat with the AI assistant.',
    off: 'The website chat answers nobody and points visitors to WhatsApp.',
    more: {
      on: 'Visitors to the website can chat with the AI assistant, which answers from the published listings using Bona’s AI service (OpenAI).',
      off: 'The website chat answers nobody: a visitor who opens it is asked to write on WhatsApp. No AI cost.',
    },
  },
  {
    group: 'Website and ads', key: 'ad_data_enabled', title: 'Lead data to ad platforms',
    on: 'The server tells ad platforms about leads, where cookies allow.',
    off: 'The server tells no ad platform about leads.',
    more: {
      on: 'The server tells the ad platforms set up on it, such as Meta, Google Analytics and TikTok, about leads, WhatsApp clicks and how leads progress, only for visitors whose cookie choice allows it, so the ads learn what works.',
      off: 'The server tells no ad platform about leads; what happens while it is off is not sent later. The tags in the website itself are not changed by this switch.',
    },
  },
  {
    group: 'Bona Reach', key: 'reach_enabled', title: 'Bona Reach', big: true,
    on: 'A daily list of up to 10 old TK leads; each gets one message.',
    off: 'No daily list is planned and no old TK lead is written to.',
    more: {
      on: 'Saturday to Thursday from 08:30 (at once if you turn it on later, until 17:00), a list of up to 10 old TK leads comes to your WhatsApp: people whose needs fit Bona’s listings, and owners who want to sell or let. Two hours after that list reaches you, Bona’s number sends each of them one message, between 10:30 and 19:30, unless you write #dana reach stop (all of today) or #dana reach skip with their list numbers (for example #dana reach skip 3 7). Nobody is written to twice. Turning it off holds the messages not sent yet; turned on again the same day, the rest of that day’s list goes out.',
      off: 'No daily list is planned and no old TK lead is written to.',
    },
  },
  {
    group: 'Back office', key: 'telegram_handoff', title: 'Telegram hand-off',
    on: 'Each new buyer hand-off also goes to the secretary’s Telegram.',
    off: 'Hand-offs reach you on WhatsApp only.',
    more: {
      on: 'Each new buyer hand-off also goes to the secretary’s Telegram, without the client’s name or number.',
      off: 'Hand-offs reach you on WhatsApp only.',
    },
  },
  {
    group: 'Back office', key: 'daily_summary', title: 'The 08:00 daily summary',
    on: 'A summary comes to your WhatsApp each morning at 08:00.',
    off: 'No morning summary; your other notes still come.',
    more: {
      on: 'Each morning at 08:00 a summary of new enquiries, viewings and chats waiting for a reply comes to your WhatsApp, while Notes is on.',
      off: 'No morning summary; your other notes still come.',
    },
  },
  // The owner's Claude app (2026-12-16 MCP spec §3, lib/mcp-action.mjs): two small switches, both off until he turns them on.
  {
    group: 'Claude app', key: 'mcp_writes', title: 'Claude app: changes',
    on: 'Claude may change leads: stage, notes, tasks, handler, viewings.',
    off: 'Claude in your Claude app can read Bona but changes nothing.',
    more: {
      on: 'Claude in your own Claude app (the Bona connector) may move a lead’s stage, add a note, a follow-up task or a viewing task, and hand an inbox chat to someone on the team. The Claude app asks you before each change, and each one is logged under your name as done by Claude. It never deletes anything. Stop everything turns this off.',
      off: 'Claude in your Claude app can still read Bona’s leads, chats, calls and numbers, but every change it tries is refused.',
    },
  },
  {
    group: 'Claude app', key: 'mcp_sends', title: 'Claude app: WhatsApp messages',
    on: 'Claude may send WhatsApp replies to inbox clients, 20 a day at most.',
    off: 'Claude in your Claude app sends no WhatsApp message.',
    more: {
      on: 'Claude may send a reply to a client already in the Bona inbox, from Bona’s number, exactly like a reply from the dashboard: never to a new number, a colleague or the never list, and only while Changes above, Sending and Replies from the dashboard are on. At most 20 a day (Riyadh time). The Claude app shows you the exact text and asks before each one. Stop everything turns this off.',
      off: 'Claude in your Claude app sends no WhatsApp message to anyone.',
    },
  },
  // The jobs on the owner's PC (Phase 2 step 1): the PC mirror reads these over GET /v1/switches (lib/switches.mjs) about
  // once a minute. A row is here only when its job obeys it (team.mjs PC_ROWS_SHOWN); the line under it says what the PC confirmed.
  ...[['post_instagram', 'Instagram posts', 'Instagram'], ['post_facebook', 'Facebook posts', 'Facebook']].map(([key, title, name]) => ({
    group: PC_GROUP, key, title,
    on: `Scheduled posts go out to ${name}.`,
    off: `No post goes out to ${name}.`,
    more: {
      on: `The daily publisher on your PC posts to ${name} on its schedule. It checks this switch before each post.`,
      off: `The daily publisher on your PC skips ${name} until you turn this on. It checks this switch before each post, so a change reaches it within about a minute. Posts to the other platforms are not affected.`,
    },
  })),
  ...[['post_tiktok', 'TikTok posts', 'TikTok'], ['post_linkedin', 'LinkedIn posts', 'LinkedIn']].map(([key, title, name]) => ({
    group: PC_GROUP, key, title,
    on: `Scheduled posts go out to ${name}.`,
    off: `No post goes out to ${name}.`,
    more: {
      on: `The browser publisher on your PC posts to ${name} on its schedule. It checks this switch before each post.`,
      off: `The browser publisher on your PC skips ${name} until you turn this on. It checks this switch before each post, so a change reaches it within about a minute. Posts to the other platforms are not affected.`,
    },
  })),
  {
    group: PC_GROUP, key: 'intake_enabled', title: 'Listing intake',
    on: 'Brochures you send in the listings group become website listings.',
    off: 'No new listing job starts; what you send is kept for later.',
    more: {
      on: 'The listing intake on your PC turns the brochures and commands you send in the WhatsApp listings group into website listings. It checks this switch every 20 seconds.',
      off: 'The listing intake on your PC starts no new job until you turn this on. A listing it is already publishing finishes, and queued work is kept. What you send meanwhile is kept and handled when you turn it back on; the group gets one short reply saying intake is paused. A change reaches it within one to two minutes.',
    },
  },
  {
    group: PC_GROUP, key: 'cold_email_enabled', title: 'Bona cold emails (Sellbird)',
    on: 'Each workday a new list is made and sent automatically.',
    off: 'No new list and no automatic send; replies are still watched.',
    more: {
      on: 'Sellbird on your PC makes the day’s list of Bona cold emails each workday morning and sends it automatically later that morning. It checks this switch before each of the two steps.',
      off: 'Sellbird makes no new list and sends nothing automatically until you turn this on. Replies to emails already sent are still watched and reach you, and a list you ask Hermes to send by hand still goes. A2Z’s cold emails are not affected. A change reaches it within about a minute.',
    },
  },
  {
    group: PC_GROUP, key: 'call_alert', title: 'Call alert to you',
    on: 'Each call on the Bona line sends a note to your WhatsApp.',
    off: 'No call note to your WhatsApp; calls wait and come later as one note.',
    more: {
      on: 'The call alert on your PC sends one note to your WhatsApp for each call on the Bona line, about a minute after the call ends. It checks this switch every minute.',
      off: 'The call alert on your PC sends you nothing until you turn this on. No call is lost: when you turn it back on, the calls that came meanwhile reach you as one “earlier calls” note. The calls themselves, their recordings and the Calls page are not affected. A change reaches it within one to two minutes.',
    },
  },
  // The Call button (2026-12-18 design D5): read by this API before every dial ticket, and by the PC phone line before
  // every dial (its mirrored file; a missing file is off there). Ships off; Stop everything turns it off.
  {
    group: PC_GROUP, key: 'phone_dial', title: 'Call from the dashboard',
    on: 'Call buttons ring leads from Bona’s SIM; you talk on Bona’s phone page.',
    off: 'No Call button on leads or calls; Bona’s line places no outgoing call.',
    more: {
      on: 'You see a Call button on a lead’s page and a Call back button on a phone call’s page (only you, the owner). It opens Bona’s phone page with the person’s name and number; you tap Call there, the phone on your PC rings the number from Bona’s SIM, and you talk in the browser. It works on a device where you opened your Bona phone link. The call is recorded and shows on the Calls page as Outbound. Stop everything turns this off.',
      off: 'The dashboard shows no Call button and gives out no call, and the phone line on your PC places no outgoing call. Incoming calls to Bona are not affected. A change reaches the PC within about a minute.',
    },
  },
  {
    group: 'Email (not built yet)', key: 'email_replies', title: 'Email replies', pending: true,
    on: 'Does nothing yet: email is being built.',
    off: 'Does nothing yet: email is being built.',
    more: {
      on: 'When on, the AI assistant answers enquiry emails to info@bona-real-estate.com, but only once the sender address has been checked.',
      off: 'When off, clients’ email is sorted by its headers and listed for you; no AI reads it.',
    },
  },
  {
    group: 'Email (not built yet)', key: 'owner_mail_copy', title: 'Platform mail to your Gmail', pending: true,
    on: 'Does nothing yet: email is being built.',
    off: 'Does nothing yet: email is being built.',
    more: {
      on: 'When on, account and security mail to info@bona-real-estate.com from trusted platforms (Meta, WhatsApp, Google, TikTok and similar) is copied to your Gmail.',
      off: 'When off, platform mail stays in Bona’s mailbox only.',
    },
  },
].map((row) => Object.freeze({ ...row, more: Object.freeze(row.more) })));

/** The four switches that ask before they change (2026-12-13 spec §1.3), both ways. */
export const BIG_SWITCHES = Object.freeze(SWITCH_ROWS.filter((r) => r.big === true).map((r) => r.key));

/** The Bona controls (2026-12-11 design §3), as before: their rows of SWITCH_ROWS (key, title, one line, long text). */
const CONTROL_KEYS = ['web_chat_enabled', 'ad_data_enabled', 'telegram_handoff', 'daily_summary'];
export const CONTROLS = Object.freeze(CONTROL_KEYS.map((k) => SWITCH_ROWS.find((r) => r.key === k)));

/**
 * Switches that are on but cannot act, in the owner's words (2026-12-11 design §3). `s` holds booleans read the same
 * fail-closed way as the switches. Reach's needs come from lib/reach/send.mjs (dana_enabled, sending_enabled) and
 * lib/reach/index.mjs (its list note must be sent: owner_notes). `s.pcStaleSince` is team.pcStaleSince(): when the PC
 * mirror's last report came (ms) while it is older than 5 minutes, else null.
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
  // The PC mirror is silent (a PC that is off overnight reads the same): the jobs there run on the files they have.
  if (isInstant(s.pcStaleSince)) {
    out.push(`The PC has not reported its switches since ${riyadh(s.pcStaleSince)}. Until it reports again, a change under “On your PC” may not reach the PC: its jobs keep the last values they got. The PC may be off or offline.`);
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
  // Two tiles first (P1 2026-12-13): what was spent against the stop in force; red once the spend has reached it.
  const tile = (label, used, stop) => {
    const hit = num(used) && num(stop) && used >= stop;
    return `<div class="kc"><u>${esc(label)}</u><b class="n${hit ? ' alert' : ''}">${esc(spent(used))}<i>${
      esc(num(stop) ? `of ${usd(stop)}` : 'limit not known')}</i></b></div>`;
  };
  return `<h2 style="margin-top:28px">AI spend limits</h2>
<div class="kpis">${tile('Spent today', l.spentToday, l.dayStop)}${tile('Spent this month', l.spentMonth, l.monthStop)}</div>
${row('brain_day_stop_usd', 'Per day', l.dayStop, l.dayCeiling, l.daySet, l.spentToday, 'today')}
${row('brain_month_stop_usd', 'Per month', l.monthStop, l.monthCeiling, l.monthSet, l.spentMonth, 'this month')}
<details class="how"><summary>How the limits work…</summary>
<p class="sub">These limits cover the Bona AI: WhatsApp answers, Bona Reach, email sorting, and the website chat when it runs on the AI.${web ? '' : ' The website chat runs on Retell now; this limit does not cover it.'}</p>
<p class="sub">When the AI’s spend reaches a limit, the AI stops until the next day or month (Riyadh time), or until you raise the limit: WhatsApp clients get a holding line and the chat goes to the team${web ? ', and the website chat asks visitors to write on WhatsApp. The website chat stops at half of each limit, so WhatsApp keeps the rest.' : '.'} 0 stops the AI now. The limit is checked before every AI request: one that could pass the limit is not sent, so the AI stops a little before it. A limit can only be lower than the server’s ceiling; leave a box empty to use the ceiling.</p>
</details>`;
}

/**
 * One switch as the Switches tab draws it (2026-12-13 spec §1.2): the toggle (green on, grey off; `role="switch"`, its
 * accessible name the action, "Turn off Website AI chat"), the name and one line; under it, "more" with the long text
 * and the who-line (`who`, already escaped). A small switch's toggle is the submit button of a form posting the same
 * fields as before (the marker, one key, '0' or '1'); a big one's is a link to its confirm page (§1.3), which holds the
 * real form. Every value is escaped; the key and `to` are fixed by SWITCH_ROWS and the state.
 */
function switchRow(def, { isOn, line, more, who = '', extra = '' }) {
  const to = isOn ? '0' : '1';
  const label = `${isOn ? 'Turn off' : 'Turn on'} ${def.title.replace(/^The /, 'the ')}`;
  const attrs = `class="tgl" role="switch" aria-checked="${isOn ? 'true' : 'false'}" aria-label="${esc(label)}"`;
  const toggle = def.big === true
    ? `<a ${attrs} href="/dashboard/team/confirm?key=${encodeURIComponent(def.key)}&amp;to=${to}"><span class="kn"></span></a>`
    : `<form method="post" action="/v1/admin/settings" class="swf"><input type="hidden" name="_dash" value="1"><input type="hidden" name="${esc(def.key)}" value="${to}"><button type="submit" ${attrs}><span class="kn"></span></button></form>`;
  const tag = def.pending === true ? ' <span class="tag warn">not built yet</span>' : '';
  return `<div class="swr" id="sw-${esc(def.key)}"><div class="sw">${toggle}<div class="swt"><b>${esc(def.title)}</b>${tag}<span class="sub">${esc(line)}</span></div></div>${extra}
<details class="swm"><summary>more</summary><p class="sub">${esc(more)}${who}</p></details></div>`;
}

/**
 * The confirm step for a big switch (2026-12-13 spec §1.3), owner only (routes.mjs checks the key and `to`): what turning
 * it on or off does (the long text of the state it turns to) and the real form, posting the same fields as the old
 * button did (the marker, the key, '0' or '1'; Bona Reach also the stamp drawn now, `reachSeen`), with Cancel back to
 * the Switches tab. A switch already in that state says so, with only the Back link.
 *
 * As the Switches tab says it: turning the AI assistant off names the chats under test it keeps answering (`tests`, the
 * inbox's count: lib/dana-wa.mjs answers them while the assistant is off by hand), and turning Bona Reach on while the
 * system paused it (`reachPaused`) says so too.
 */
export function confirmSwitchPage({ me, def, to, isOn, reachSeen = '', tests = 0, reachPaused = false }) {
  const word = to === '1' ? 'on' : 'off';
  const noun = def.title.replace(/^The /, 'the ');
  if ((to === '1') === (isOn === true)) {
    const body = `<p class="sub">${esc(`${def.title} is already ${word}.`)}</p>
<p><a href="/dashboard/team/switches">Back</a></p>`;
    return layout({ title: def.title, active: '/dashboard/team', me, body });
  }
  const fields = { [def.key]: to, ...(def.key === 'reach_enabled' ? { reach_seen: typeof reachSeen === 'string' ? reachSeen : '' } : {}) };
  const n = Number.isInteger(tests) && tests > 0 ? tests : 0;
  const more = def.key === 'dana_enabled' && to === '0' && n > 0
    ? `The AI assistant answers nobody on WhatsApp, except ${n} chat${n === 1 ? '' : 's'} under test. To try it on one chat first, open that chat and use its “test on this chat” button.`
    : def.more[word];
  const paused = def.key === 'reach_enabled' && to === '1' && reachPaused === true
    ? '<p class="sub">Paused by the system for safety; a WhatsApp alert says why.</p>\n'
    : '';
  const body = `${paused}<p class="sub">${esc(more)}</p>
<form method="post" action="/v1/admin/settings" style="display:inline;margin:0 .6rem 0 0"><input type="hidden" name="_dash" value="1">${
  Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}<button type="submit">${esc(`Yes, turn it ${word}`)}</button></form>
<a href="/dashboard/team/switches">Cancel</a>`;
  return layout({ title: `Turn ${word} ${noun}?`, active: '/dashboard/team', me, body });
}

/**
 * Which look the staff dashboard has (2026-12-24 daybook design §2): drawn like a switch, but its own form (`POST /v1/admin/look`,
 * the field `look` = old or new), because it is a choice and not one of the 0/1 switches. `look`: `{ isNew, mayOpen, mayTurn, who }`; without `mayTurn` it only tells.
 */
function lookRow(look) {
  if (!look || typeof look !== 'object') return '';
  const isNew = look.isNew === true;
  const line = isNew ? 'Everyone on the team sees the new dashboard.' : `The team sees the old dashboard. Only ${look.mayOpen === true ? 'your own' : 'the first owner’s'} account can open the new one.`;
  const more = isNew
    ? 'An old address opens its new page as soon as that page is ready; the others stay as they are. Turn it off and everyone is back on the old dashboard at the next page they open. Nothing is lost either way: both show the same clients, chats and switches.'
    : 'Turn it on when the new pages are ready. Until then that account opens them from “New look” in the menu, and nobody else can.';
  const form = look.mayTurn !== true ? '' : `<form method="post" action="/v1/admin/look" class="swf"><input type="hidden" name="_dash" value="1"><input type="hidden" name="look" value="${isNew ? 'old' : 'new'}"><button type="submit" class="tgl" role="switch" aria-checked="${isNew}" aria-label="${isNew ? 'Turn off' : 'Turn on'} the new dashboard"><span class="kn"></span></button></form>`;
  return `<h2 class="swg">Dashboard</h2>
<div class="swr" id="sw-look"><div class="sw">${form}<div class="swt"><b>The new dashboard</b><span class="sub">${esc(line)}${look.mayOpen === true ? ' <a href="/dashboard/day">Open it</a>' : ''}</span></div></div>
<details class="swm"><summary>more</summary><p class="sub">${esc(more)}${esc(whoLine(look.who))}</p></details></div>`;
}

/** The Team page's tabs (2026-12-13 spec §1.1), in the strip's order: each its own page, /dashboard/team/<key>. */
export const TEAM_TABS = Object.freeze([['people', 'People'], ['switches', 'Switches'], ['money', 'Money'], ['stats', 'Stats'], ['signins', 'Sign-ins']]);
const TAB_KEYS = TEAM_TABS.map(([k]) => k);

/**
 * The tab strip under the title: plain links (no script), the current one marked `aria-current="page"`. The Switches
 * link carries the count of "Check these" lines (`checks`), so a warning is seen from every tab.
 */
function tabStrip(tab, checks) {
  const links = TEAM_TABS.map(([key, label]) => {
    const count = key === 'switches' && checks > 0 ? ` <span class="c">${esc(String(checks))}</span>` : '';
    return `<a href="/dashboard/team/${key}"${key === tab ? ' aria-current="page"' : ''}>${esc(label)}${count}</a>`;
  }).join('');
  return `<nav class="tabs" aria-label="Team">${links}</nav>`;
}

/**
 * `tab` picks which tab is drawn (TEAM_TABS; anything else is Switches); Sign-ins (2026-12-13 easy-staff-sign-in
 * design §9) draws `history` with signinsTab, and People adds each member's `signin` part (peopleSignin). People (members, Add a person,
 * the never list), Switches (the "Check these" box and every switch), Money (the AI spend limits), Stats (the Ops
 * table). The banners, the flash, Stop everything and the tab strip are on every tab.
 *
 * `switches` maps each go-live key to its state; only a real `true` is on (a missing key is
 * off), the same fail-closed reading as the three switches before it; `controls` does the same
 * for the Bona controls (CONTROLS), and `telegramReady` says whether the server has the Telegram
 * hand-off's env. `who` maps a switch key to team.changedBy's answer (whoLine), and `warnings` lists
 * controlWarnings' lines, drawn in a box at the top of the Switches tab. `ops` is the injected `ops()` result, `brainOut` the `brain_out` marker (ms) or null.
 */
export function teamPage({ me, tab = 'switches', users = [], never = [], passkeys = {}, sendingEnabled = true, repliesEnabled = false, danaEnabled = false, danaStopped = false, danaSeen = '', danaConfigured = false, danaTests = 0, reachEnabled = false, reachPaused = false, fundsOut = null, brainOut = null, switches = {}, controls = {}, pc = {}, telegramReady = false, who = {}, warnings = [], ops = {}, limits = null, signin = {}, history = null, look = null, ok = null, error = null }) {
  const current = typeof tab === 'string' && TAB_KEYS.includes(tab) ? tab : 'switches';
  const checks = Array.isArray(warnings) ? warnings : [];
  // Fails closed like the setting itself: only a real `true` from team.repliesEnabled() is on.
  const repliesOn = repliesEnabled === true;
  const danaOn = danaEnabled === true;
  const reachOn = reachEnabled === true;
  const tests = Number.isInteger(danaTests) && danaTests > 0 ? danaTests : 0;
  const whoOf = (k) => esc(whoLine(who && typeof who === 'object' ? who[k] : null, k));
  const flash = knownError(error)
    ? `<div class="err">${esc(messageFor(error))}</div>`
    : (ok && Object.hasOwn(TEAM_OK, ok) ? `<div class="ok">${esc(TEAM_OK[ok])}</div>` : '');

  const passkeysOf = (userId) => {
    const list = passkeys && typeof passkeys === 'object' && Object.hasOwn(passkeys, userId) ? passkeys[userId] : null;
    return Array.isArray(list) ? list : [];
  };
  const signinOf = (userId) => (signin && typeof signin === 'object' && Object.hasOwn(signin, userId) ? signin[userId] : null);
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
    // Last login in Riyadh time, like the Face ID row under it (passkeyList), so a passkey sign-in reads the same in both.
    const lastLogin = u.last_login ? Number(u.last_login) : NaN;
    return `<tr${u.active ? '' : ' style="opacity:.55"'}><td dir="auto"><bdi>${esc(u.name)}</bdi>${self ? ' <span class="muted">(you)</span>' : ''}</td>` +
      `<td dir="ltr">${esc(fullPhone(u.phone_e164))}</td><td>${u.role === 'owner' ? 'Owner' : 'Team'}</td>` +
      `<td>${u.active ? 'Active' : 'Deactivated'}</td><td>${Number.isFinite(lastLogin) && lastLogin > 0 ? esc(riyadh(lastLogin)) : '—'}</td>` +
      `<td class="wrap">${buttons.join('')}</td></tr>` +
      // Their passkeys (2026-12-13 spec §3.4), each with Remove back to this tab; a deactivated member has none left.
      // Then their sign-in part (2026-12-13 easy-staff-sign-in design §8): last sign-in, devices, accounts, emails.
      (u.active ? `<tr class="pkrow"><td colspan="6">${passkeysOf(u.user_id).length ? '<span class="muted">Face ID</span>' : ''}${
        passkeyList(passkeysOf(u.user_id), { from: 'people' })}${signinOf(u.user_id) ? peopleSignin(u, signinOf(u.user_id), { self }) : ''}</td></tr>` : '');
  });

  const nevers = never.map((n) => `<tr><td dir="ltr">${esc(fullPhone(n.phone_e164))}</td><td dir="auto">${esc(n.note ?? '')}</td>` +
    `<td>${post('/v1/admin/never/remove', 'Remove', { phone: n.phone_e164 })}</td></tr>`);

  // Each switch reads as on only for a real `true`, as before: the four with their own prop, the Bona controls from
  // `controls`, the go-live switches from `switches`; a missing key is off.
  const state = switches && typeof switches === 'object' ? switches : {};
  const ctl = controls && typeof controls === 'object' ? controls : {};
  const own = { sending_enabled: sendingEnabled === true, inbox_replies: repliesOn, dana_enabled: danaOn, reach_enabled: reachOn };
  const isOnKey = (key) => (Object.hasOwn(own, key) ? own[key] : CONTROL_KEYS.includes(key) ? ctl[key] === true : state[key] === true);
  const rows = SWITCH_ROWS.map((def) => {
    const isOn = isOnKey(def.key);
    let line = isOn ? def.on : def.off;
    let more = isOn ? def.more.on : def.more.off;
    if (def.key === 'dana_enabled') {
      const n = `${tests} chat${tests === 1 ? '' : 's'} under test`;
      if (!isOn) {
        more = danaStopped === true
          ? 'The AI assistant answers nobody on WhatsApp, chats under test included, until you turn it on here.'
          : `The AI assistant answers nobody on WhatsApp${tests > 0 ? `, except ${n}` : ''}. To try it on one chat first, open that chat and use its “test on this chat” button.`;
        if (danaStopped === true) line = 'Off — stopped by Stop everything, chats under test included.';
        else if (tests > 0) line = `Off — except ${n}.`;
      }
      if (danaConfigured !== true) {
        line = 'Not set up for WhatsApp yet, so it sends nothing either way.';
        more += ' The AI assistant is not set up for WhatsApp yet, so nothing would be sent either way.';
      }
    } else if (def.key === 'reach_enabled') {
      // On wins over a stale pause flag: the page never says paused while the switch is on.
      if (!isOn && reachPaused === true) {
        line = 'Paused by the system for safety; a WhatsApp alert says why.';
        more = 'Paused by the system for safety (a WhatsApp alert says why). No list is planned and nothing is sent until you turn it on again.';
      }
      more += ' A dry run (#dana reach dry) reads leads’ needs with the AI, so it costs a little even while Reach is off.';
    } else if (def.key === 'telegram_handoff' && telegramReady !== true) {
      if (isOn) line = 'Switched on, but not set up on the server: nothing is sent.';
      more += ' It is not set up on the server yet, so nothing is sent either way.';
    } else if (def.pending === true) {
      more += ' Email is being built; this switch does nothing yet.';
    }
    // Stopped by Stop everything: one form that writes the assistant off as a person. That clears the stop-all mark, so
    // chats under test answer again while everyone else stays off (the page is owner only, like every switch form). It
    // carries the stop's stamp: a newer stop (the send breaker, another Stop everything) refuses it (dana_changed).
    const extra = def.key === 'dana_enabled' && !isOn && danaStopped === true
      ? `<div class="sub" style="margin:.2rem 0 .5rem">${post('/v1/admin/settings', 'Back to test chats only', { dana_enabled: '0', dana_seen: typeof danaSeen === 'string' ? danaSeen : '' })}</div>`
      : '';
    // The jobs on the PC: what the mirror last confirmed (team.pcStatuses; routes.mjs passes it as `pc`), under the row.
    const pcExtra = def.group === PC_GROUP && !extra
      ? `<div class="sub pcl" style="margin:.1rem 0 .5rem;margin-inline-start:64px;font-size:12.5px">${esc(pcLine(pc && typeof pc === 'object' ? pc[def.key] : null))}</div>`
      : extra;
    return { def, html: switchRow(def, { isOn, line, more, who: whoOf(def.key), extra: pcExtra }) };
  });
  const groups = [];
  for (const { def, html } of rows) {
    const last = groups.at(-1);
    if (last && last.name === def.group) last.rows.push(html);
    else groups.push({ name: def.group, rows: [html] });
  }
  const GROUP_NOTES = { [PC_GROUP]: 'These reach jobs on your PC through a link the PC checks about once a minute. A job is also off while its own local stop file is there; the dashboard cannot remove that file.' };
  const switchList = groups.map((g) => `<h2 class="swg">${esc(g.name)}</h2>\n${Object.hasOwn(GROUP_NOTES, g.name) ? `<p class="sub">${esc(GROUP_NOTES[g.name])}</p>\n` : ''}${g.rows.join('\n')}`).join('\n');

  const top = `${fundsBanner(fundsOut, { brainOut, nameless: true })}${flash}
<p style="margin:10px 0 14px"><a href="/dashboard/team/stop-all" style="display:inline-block;padding:.55rem 1rem;border-radius:8px;background:#b42318;color:#fff;font-weight:600;text-decoration:none">Stop everything</a> <span class="sub">Turns the automatic switches off at once; the next page lists them first.</span></p>
${tabStrip(current, checks.length)}`;

  const peopleTab = `<h2>People</h2>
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
</form>`;

  const switchesTab = `${checks.length ? `<div class="err"><b>Check these</b><ul>${checks.map((x) => `<li>${esc(String(x))}</li>`).join('')}</ul></div>` : ''}
<p class="sub">Tap a switch to turn it on or off; “more” says what it does. Sending, the AI assistant, Bona Reach and Website AI chat ask first.</p>
${switchList}
${lookRow(look)}`;

  const moneyTab = limitsSection(limits) || '<p class="sub">No limits to show.</p>';
  const tabs = { people: peopleTab, switches: switchesTab, money: moneyTab, stats: opsPanel(ops), signins: signinsTab({ history: history ?? {}, users }) };
  // The bar says "Team": the page's one title (P1 2026-12-13), so the body starts with the banners and the strip.
  return layout({ title: 'Team', active: '/dashboard/team', me, body: `${top}\n${tabs[current]}` });
}
