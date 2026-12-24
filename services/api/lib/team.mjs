/**
 * The people who may use the dashboard, the numbers that are never a client, and the
 * switches the owner controls (2026-09-27 design §3).
 *
 * A person is a name, a phone number and a role — `owner` or `staff`. The owner is seeded
 * from `BONA_OWNER_JID` on start-up; everyone else is added on the Team page. Every
 * team number, active or not, is excluded from client matching: a colleague who writes
 * "Bona" is not an enquiry, and the login code we send them says "Bona" too.
 *
 * Phone numbers are stored the way `leads.phone_e164` stores them: digits only, country
 * code first (`normalisePhone`).
 */
import { newId } from './db.mjs';
import { bareJid } from './evolution.mjs';
import { normalisePhone } from './phone.mjs';

export const ROLES = ['owner', 'staff'];
/**
 * Every setting that exists, with its default. `inbox_replies` ships '0': the team can read
 * the Bona inbox from the day it goes live, but no reply reaches a client until the owner
 * turns replies on (design D14). `dana_enabled` ships '0' for the same reason: Dana answers
 * nobody on WhatsApp until the owner turns her on, after a test on one chat (§6, P4-3).
 *
 * The full-automation switches (2026-11-27 DESIGN §5.1) all ship so that a deploy changes
 * nothing a client or the owner sees: `own_inbox` (every chat on Bona's own number joins
 * the inbox), `owner_as_client` (the owner's test switch), `calendar_booking`,
 * `email_replies` and `dana_brain` (legacy chats move from the Retell agent to the AI
 * service) ship '0', and so does `reach_enabled` (Bona Reach, 2026-12-11: the daily list of
 * old TK leads, lib/reach/index.mjs; its owner commands are `#dana reach on|off`); `owner_notes` and `owner_mail_copy` ship '1' because they only
 * gate queues that do not exist until their own tasks land. The Bona controls (2026-12-11
 * design §3) ship in the state their feature ran in on 11 Dec, so adding them changes nothing:
 * `web_chat_enabled`, `ad_data_enabled` and `daily_summary` '1', `telegram_handoff` '0'. The markers below them are
 * code state, never buttons: `owner_summary_day` (the daily summary's day), `mail_cursor`
 * and `mail_since` (the mail poller), `mail_from_ok` (the reply sender checked),
 * `dana_month_alerted` / `brain_month_alerted` (the month alerts), `brain_out` (since when
 * the AI service has not answered), the restart-safe spend counters `brain_usd_day` /
 * `brain_usd_month` (micro-USD; the website chat adds to them through `addBrainSpend`, T28),
 * `owner_command_ts`, the time of the newest owner
 * `#dana …` command applied to each switch (lib/owner-test.mjs, PR-A2: `<switch>:<ms>`
 * pairs, comma-separated), so a restart never lets an older command undo a newer one, and
 * `greeting_seen`, the Greeting/Away detector's memory of the sent texts the owner's test chat
 * drops (lib/inbox/ingest.mjs, PR-A2): `<text hash>.<chat hash>.<ms>` marks, comma-separated,
 * at most 500, so a restart forgets no copy the transcript does not keep. Hashes and times
 * only: never a text, a number or a lead id.
 */
export const SETTINGS_DEFAULTS = {
  sending_enabled: '1', inbox_replies: '0', dana_enabled: '0', retell_funds_out: '', retell_funds_alerted: '',
  own_inbox: '0', owner_as_client: '0', calendar_booking: '0', owner_notes: '1', email_replies: '0', owner_mail_copy: '1', dana_brain: '0',
  reach_enabled: '0',
  web_chat_enabled: '1', ad_data_enabled: '1', telegram_handoff: '0', daily_summary: '1',
  owner_summary_day: '', mail_cursor: '', mail_since: '', mail_from_ok: '', dana_month_alerted: '',
  brain_out: '', brain_usd_day: '', brain_usd_month: '', brain_month_alerted: '', owner_command_ts: '', greeting_seen: '',
  brain_day_stop_usd: '', brain_month_stop_usd: '',
  // The PC jobs' switches (2026-12-15 Phase 2): the PC mirror reads them over GET /v1/switches (lib/switches.mjs). Each
  // ships as the job ran before, so a deploy changes nothing: the phone AI answers, posts go out, intake runs, call
  // notes come, cold email goes; the recorded-message voice (ElevenLabs) stays off. The minutes number: '' = no limit.
  phone_ai_enabled: '1', phone_voice_eleven: '0', post_instagram: '1', post_facebook: '1', post_tiktok: '1', post_linkedin: '1',
  cold_email_enabled: '1', intake_enabled: '1', call_alert: '1', phone_ai_minutes_day: '',
  // The Call button (2026-12-18 design D5, lib/dial.mjs): a new feature, so it ships OFF. The API checks it before every
  // dial ticket, and the PC phone line reads its mirrored file before every dial (a missing file is OFF there).
  phone_dial: '0',
  // The owner's Claude app (2026-12-16 MCP spec §3, lib/mcp-action.mjs): Claude may change leads (`mcp_writes`) and send a
  // WhatsApp reply to an inbox client (`mcp_sends`, which needs `mcp_writes` too). Both ship off; Stop everything turns them off.
  mcp_writes: '0', mcp_sends: '0',
  // Files, voice notes and the property picker in the inbox, and the AI's brochure rule (2026-12-21 design-bona.md §3): all ship off.
  inbox_attach: '0', inbox_picker: '0', bot_brochure_ask: '0',
  // Which look the staff dashboard has (dashboard/day/look.mjs, 2026-12-24 design §2): 'old' or 'new'. A choice, not one of the
  // 0/1 switches: it starts and stops nothing, so it is not in SWITCH_KEYS, the `ai_switches` view or Stop everything.
  dashboard_look: 'old',
  // The mirror's last report (savePcReport): one fixed row, never a person. Not a switch, and the Team page's form cannot post it.
  pc_switch_report: '',
};
/**
 * A stored instant: `''` (none) or a whole ms timestamp. The Retell funds watch
 * (lib/dana-funds.mjs, 2026-10-05 design R2) keeps two of these: `retell_funds_out`, when
 * Retell started refusing for lack of credit, and `retell_funds_alerted`, the owners' last
 * alert about it. Neither is a switch: the Team page's form cannot post them.
 */
const INSTANT = /^(?:|\d{1,16})$/;
/**
 * The latest instant a reader takes from a stored INSTANT: the last date a Date can hold
 * (8.64e15 ms), less a day so a time-zone shift still renders. Sixteen digits can say more,
 * and a value past it is junk, not an outage.
 */
const MAX_INSTANT_MS = 8.64e15 - 86_400_000;
/** A calendar month and day, shape only (`2026-02-31` passes; the code writing it uses a real clock). */
const MONTH = String.raw`\d{4}-(?:0[1-9]|1[0-2])`;
const DAY = String.raw`${MONTH}-(?:0[1-9]|[12]\d|3[01])`;
/** A whole number written the one way: no sign, no leading zero, no exponent, at most 15 digits. */
const COUNT = String.raw`(?:0|[1-9]\d{0,14})`;
const SWITCH = Object.freeze(['0', '1']);
/** One Greeting/Away mark (lib/inbox/ingest.mjs): a text hash, a chat hash, the copy's time. */
const GREETING_MARK = String.raw`[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{11}\.\d{1,16}`;
/**
 * The values each setting may hold: a list, or a pattern the whole value must match. Every
 * key has an entry (team.test.mjs checks it), so none accepts any string.
 */
export const SETTINGS_ALLOWED = {
  sending_enabled: SWITCH, inbox_replies: SWITCH, dana_enabled: SWITCH,
  retell_funds_out: INSTANT, retell_funds_alerted: INSTANT,
  own_inbox: SWITCH, owner_as_client: SWITCH, calendar_booking: SWITCH, owner_notes: SWITCH,
  email_replies: SWITCH, owner_mail_copy: SWITCH, dana_brain: SWITCH,
  reach_enabled: SWITCH,
  web_chat_enabled: SWITCH, ad_data_enabled: SWITCH, telegram_handoff: SWITCH, daily_summary: SWITCH,
  owner_summary_day: new RegExp(`^(?:|${DAY})$`),
  // A JMAP Email state string: opaque, so any visible ASCII, but never a blank or a control.
  mail_cursor: /^[\x21-\x7e]{0,256}$/,
  mail_since: INSTANT, mail_from_ok: INSTANT, brain_out: INSTANT,
  // The month alerts fire at 80% and at 100%: the month, and the level last sent.
  dana_month_alerted: new RegExp(`^(?:|${MONTH}(?::(?:80|100))?)$`),
  brain_month_alerted: new RegExp(`^(?:|${MONTH}(?::(?:80|100))?)$`),
  brain_usd_day: new RegExp(`^(?:|${DAY}:${COUNT})$`),
  brain_usd_month: new RegExp(`^(?:|${MONTH}:${COUNT})$`),
  // `<switch>:<ms>` pairs, comma-separated, one per switch a command has set (seven today, reach_enabled the seventh).
  owner_command_ts: /^(?:|[a-z_]{1,32}:\d{1,16}(?:,[a-z_]{1,32}:\d{1,16}){0,15})$/,
  // 16 + 11 base64url characters (two truncated SHA-256 hashes) and a time, at most 500 marks (ingest's GREETING_MARKS).
  greeting_seen: new RegExp(`^(?:|${GREETING_MARK}(?:,${GREETING_MARK}){0,499})$`),
  // The owner's AI spend limits (2026-12-11 design §3, lib/spend-limits.mjs): '' (= the server's env ceiling) or whole
  // USD written the one way, 0 to 999999. Not switches, so /v1/admin/settings never takes them: only /v1/admin/limits,
  // which also refuses a value above the ceiling.
  brain_day_stop_usd: /^(?:|0|[1-9]\d{0,5})$/,
  brain_month_stop_usd: /^(?:|0|[1-9]\d{0,5})$/,
  phone_ai_enabled: SWITCH, phone_voice_eleven: SWITCH, post_instagram: SWITCH, post_facebook: SWITCH, post_tiktok: SWITCH,
  post_linkedin: SWITCH, cold_email_enabled: SWITCH, intake_enabled: SWITCH, call_alert: SWITCH, phone_dial: SWITCH,
  // Whole minutes a day, 1 to 1440, written the one way; '' = no limit.
  phone_ai_minutes_day: /^(?:|[1-9]\d{0,2}|1[0-3]\d{2}|14[0-3]\d|1440)$/,
  mcp_writes: SWITCH, mcp_sends: SWITCH,
  inbox_attach: SWITCH, inbox_picker: SWITCH, bot_brochure_ask: SWITCH,
  dashboard_look: Object.freeze(['old', 'new']),
  // What the mirror reported (JSON, see savePcReport): the shape only; the writer and the reader check each entry.
  pc_switch_report: /^(?:|\{"revision":"\d{1,20}","applied":\{[^{}]{0,1500}\},"local_off":\[[^\[\]]{0,600}\]\})$/,
};
/** The owner's on/off switches: each one is '0' or '1' and nothing else, and fails closed. */
export const SWITCH_KEYS = Object.keys(SETTINGS_ALLOWED).filter((k) => SETTINGS_ALLOWED[k] === SWITCH);
/**
 * What Stop everything turns off (2026-12-11 design §3): every switch for a feature that acts with nobody watching.
 * It leaves Sending, Replies, Notes, the daily summary, the Telegram hand-off and forms alone (owner decision 11 Dec:
 * leads are still saved, the owner is still told, the team can still answer by hand). Phases 2-3 add their keys. The Claude
 * app's two switches joined on 16 Dec 2026 (MCP spec §3): Stop everything stops Claude's changes and messages too.
 * The Call button (`phone_dial`, 18 Dec 2026) is the one PC key here: it ships '0' and the API itself checks it before
 * every dial ticket (no ticket, no call), so it obeys Stop everything at once, before any live check of the PC side.
 */
export const STOP_ALL_KEYS = Object.freeze([
  'dana_enabled', 'reach_enabled', 'calendar_booking', 'web_chat_enabled', 'ad_data_enabled', 'email_replies', 'mcp_writes', 'mcp_sends',
  'phone_dial',
]);
/**
 * The eleven keys the PC mirror serves (GET /v1/switches): ten switches and the phone minutes number. Only phone_dial is
 * in STOP_ALL_KEYS: any other key joins it only after its job is verified to obey it live (Phase 2 plan, rules under
 * §2); phone_dial is checked by this API before each dial ticket, so it needs no live check to obey it.
 */
export const PC_KEYS = Object.freeze([
  'phone_ai_enabled', 'phone_voice_eleven', 'post_instagram', 'post_facebook', 'post_tiktok', 'post_linkedin',
  'cold_email_enabled', 'intake_enabled', 'call_alert', 'phone_ai_minutes_day', 'phone_dial',
]);
/**
 * The keys with a row on the Team page ("On your PC"): only a job that obeys its switch gets one, so a later change adds
 * one key here (the phone rows in step 2).
 * intake_enabled joined on 16 Dec 2026, once bona-intake ran the new code from its own checkout (PR 166);
 * cold_email_enabled the same day, once Sellbird's switch check was in its live tools folder; call_alert the same day,
 * once ~/bona-line ran call_alert.py with its switch check (8a4cd4a, bona-line-call-alert.timer). phone_dial (the Call
 * button, 18 Dec 2026) has its row from the start: the API obeys it itself (no ticket while it is off), and it ships off.
 */
export const PC_ROWS_SHOWN = Object.freeze(['post_instagram', 'post_facebook', 'post_tiktok', 'post_linkedin', 'intake_enabled', 'cold_email_enabled', 'call_alert', 'phone_dial']);
/**
 * The mirror reports after each good run, about once a minute. A last report older than this is stale, and the Team page
 * says so (2026-12-11 design §3: "a PC switch whose last mirror report is older than 5 min").
 */
export const PC_REPORT_STALE_MS = 5 * 60 * 1000;
/** The most a spend counter holds (COUNT: 15 digits of micro-USD). */
const MAX_SPEND_MICRO = 999_999_999_999_999;
/**
 * A spend counter addBrainSpend may add to or start again: '' (none yet) or `<period>:<digits>`, the shapes the brain
 * reads (lib/brain.mjs readSpend). Any other value (set by hand, or damaged) is never read as 0 or written over (T28
 * fix round 3, Codex 2): the add is refused whole (TeamError spend_unreadable).
 */
const SPEND_SHAPE = { brain_usd_day: /^(?:|\d{4}-\d{2}-\d{2}:\d{1,15})$/, brain_usd_month: /^(?:|\d{4}-\d{2}:\d{1,15})$/ };
/**
 * addBrainSpend's one statement per counter (T28): adds to a `<period>:<digits>` value of the same period in SQL, else
 * (another period, an empty value, no row) writes `<period>:<micro>`. A value that is not a counter never gets here
 * (addBrainSpend refuses it first, SPEND_SHAPE). Numbers bind as REAL in
 * node:sqlite, hence the casts.
 */
const ADD_SPEND_SQL = `INSERT INTO settings (key, value, updated, updated_by) VALUES ($key, $period || ':' || CAST($micro AS INTEGER), $ts, $by)
  ON CONFLICT(key) DO UPDATE SET
    value = CASE
      WHEN substr(settings.value, 1, length($period) + 1) = $period || ':'
        AND length(settings.value) BETWEEN length($period) + 2 AND length($period) + 16
        AND length(CAST(settings.value AS BLOB)) = length(settings.value)
        AND substr(settings.value, length($period) + 2) NOT GLOB '*[^0-9]*'
      THEN $period || ':' || min(CAST(substr(settings.value, length($period) + 2) AS INTEGER) + CAST($micro AS INTEGER), ${MAX_SPEND_MICRO})
      ELSE excluded.value END,
    updated = excluded.updated, updated_by = excluded.updated_by
  RETURNING value`;
export const MAX_NAME = 80;
export const MAX_NEVER_NOTE = 120;

export class TeamError extends Error {
  constructor(code) {
    super(code);
    this.name = 'TeamError';
    this.code = code;
  }
}

const jidFor = (digits) => `${digits}@s.whatsapp.net`;
const plain = (row) => (row ? { ...row } : null);

/**
 * A phone fit to identify a person on the team: not a lid id, not a raw jid with a
 * device suffix, no letters — and, once normalised, an international number (never
 * one still starting with the local trunk `0`, which means `normalisePhone` could not
 * add a country code to it). Returns `null` rather than throwing, like `normalisePhone`.
 */
function cleanPhone(raw) {
  const s = String(raw ?? '');
  if (/[@:]/.test(s) || /[a-zA-Z]/.test(s)) return null;
  const digits = normalisePhone(s);
  return digits && !digits.startsWith('0') ? digits : null;
}

// Bidi control characters (Unicode category Cf, not Cc, so `\p{Cc}` misses them): the
// Arabic Letter Mark plus the explicit directional marks, embeddings, overrides and
// isolates. A name carrying one of these can repaint how the *rest* of the row reads —
// e.g. a trailing U+202E (RLO) turning the table cells after it right-to-left — so they
// are stripped at the source rather than merely contained on render.
const BIDI_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/g;

/**
 * Truncated by code point (never splitting a surrogate pair), control and bidi-control
 * characters gone, internal whitespace collapsed to single spaces, trimmed.
 * `null`/`undefined` (and anything that cleans down to nothing) become `fallback`,
 * never the string `"null"`.
 */
function cleanName(raw, fallback = '') {
  const truncated = Array.from(String(raw ?? '')).slice(0, MAX_NAME).join('');
  const collapsed = truncated.replace(/\p{Cc}/gu, '').replace(BIDI_CONTROLS, '').replace(/\s+/g, ' ').trim();
  return collapsed || fallback;
}

/**
 * @param {ReturnType<import('./db.mjs').openDb>} store
 * @param {{ now?: () => number, log?: (e: object) => void,
 *           ownerTest?: object|(() => object|null)|null }} [o]
 *   `ownerTest` is lib/owner-test.mjs (2026-11-27 DESIGN §3.2, PR-A2), or a function that returns
 *   it: index.mjs builds it after the team, which it reads. While its `active()` is true, the
 *   owner's own number (its `ownerDigits()`, BONA_OWNER_JID) and his users-row lid (its
 *   `ownerLid()`) are not excluded, so his test chat is a client's chat; every other team number,
 *   another owner-role account included, stays excluded, and the never list still wins. Left
 *   out, or answering anything but true, nothing changes.
 */
export function createTeam(store, { now = () => Date.now(), log = () => {}, ownerTest = null } = {}) {
  const { db, transaction } = store;
  /** The test switch, read on every call; a missing one, or one that throws, is no switch. */
  const testSwitch = () => {
    try {
      const t = typeof ownerTest === 'function' ? ownerTest() : ownerTest;
      return t && t.active?.() === true ? t : null;
    } catch { return null; }
  };
  /** The owner's digits while his test is in force, else null (fail closed: he stays excluded). */
  function exceptPhone() {
    const t = testSwitch();
    if (!t) return null;
    try { return normalisePhone(t.ownerDigits?.() ?? '') ?? null; } catch { return null; }
  }
  /** The owner's users-row lid while his test is in force, else null (isExcludedLead below reads it). */
  function exceptLid() {
    const t = testSwitch();
    if (!t) return null;
    try {
      const lid = t.ownerLid?.();
      return typeof lid === 'string' && lid ? lid : null;
    } catch { return null; }
  }
  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) { s = db.prepare(sql); stmts.set(sql, s); }
    return s;
  };

  const getUser = (userId) => plain(prep('SELECT * FROM users WHERE user_id = ?').get(String(userId ?? '')));
  function getUserByPhone(phone) {
    const digits = normalisePhone(phone);
    return digits ? plain(prep('SELECT * FROM users WHERE phone_e164 = ?').get(digits)) : null;
  }
  const listUsers = () => prep('SELECT * FROM users ORDER BY active DESC, role ASC, name ASC').all().map(plain);
  const activeOwners = () => prep("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1").get().n;

  /**
   * Maps the UNIQUE constraint on `phone_e164` to a `TeamError`, never a raw SQLite error. A clash on the `user_id`
   * PRIMARY KEY is not the phone's fault (it was one on PR 232's CI, when newId had 2 random bytes; it has 6 since PR
   * 248), so it gets a fresh id, at most 3 tries in all; after that the SQLite error is thrown.
   */
  function insertUser({ name, digits, role }) {
    for (let tries = 1; ; tries += 1) {
      const userId = newId('USR');
      try {
        prep('INSERT INTO users (user_id, name, phone_e164, wa_jid, role, active, created) VALUES (?,?,?,?,?,1,?)')
          .run(userId, name, digits, jidFor(digits), role, now());
      } catch (err) {
        const message = String(err?.message ?? '');
        if (message.includes('UNIQUE constraint failed: users.phone_e164')) throw new TeamError('duplicate_phone');
        if (message.includes('UNIQUE constraint failed: users.user_id') && tries < 3) continue;
        throw err;
      }
      return getUser(userId);
    }
  }

  /**
   * Make sure the env phone number has an active owner account, and give him every
   * session that predates accounts (there was only ever one person who could have
   * opened them). Idempotent when called again with the same phone.
   *
   * The env phone is looked up directly: an existing active owner there is returned
   * as-is; an existing staff member (or a deactivated owner) there is promoted and
   * reactivated; a stranger is inserted as a new owner. A prior owner at a different
   * phone is never touched — several owners are allowed, and the old one is not
   * demoted just because the env var moved. When the resolved owner's phone differs
   * from another active owner's, `log` is told (no phone numbers or names) so a
   * changed `BONA_OWNER_JID` is visible in the logs, not just in the `users` table.
   */
  function ensureOwner({ phone, name = 'Owner' }) {
    const digits = cleanPhone(phone);
    if (!digits) throw new TeamError('bad_phone');
    return transaction(() => {
      const existing = getUserByPhone(digits);
      let owner;
      if (existing && existing.role === 'owner' && existing.active) {
        owner = existing;
      } else if (existing) {
        // Same rule as reactivateUser: an inactive owner row comes back with no passkey (a staff member being promoted
        // is active and keeps his).
        if (!existing.active) prep('DELETE FROM passkeys WHERE user_id = ?').run(existing.user_id);
        prep("UPDATE users SET role = 'owner', active = 1, deactivated = NULL WHERE user_id = ?").run(existing.user_id);
        owner = getUser(existing.user_id);
      } else {
        owner = insertUser({ name: cleanName(name, 'Owner'), digits, role: 'owner' });
      }
      const others = prep("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1 AND phone_e164 != ?").get(digits).n;
      if (others > 0) log({ evt: 'team.owner_env_changed' });
      prep('UPDATE auth_sessions SET user_id = ? WHERE user_id IS NULL').run(owner.user_id);
      return owner;
    });
  }

  function addUser({ name, phone, role = 'staff' } = {}) {
    const clean = cleanName(name);
    if (!clean) throw new TeamError('bad_name');
    const digits = cleanPhone(phone);
    if (!digits) throw new TeamError('bad_phone');
    if (!ROLES.includes(role)) throw new TeamError('bad_role');
    return insertUser({ name: clean, digits, role });
  }

  /** Off, logged out everywhere, codes and sign-in links void, phone alerts, passkeys, linked accounts and devices gone — one transaction. */
  function deactivateUser(userId) {
    return transaction(() => {
      const user = getUser(userId);
      if (!user) throw new TeamError('not_found');
      if (!user.active) return user;
      if (user.role === 'owner' && activeOwners() <= 1) throw new TeamError('last_owner');
      prep('UPDATE users SET active = 0, deactivated = ? WHERE user_id = ?').run(now(), user.user_id);
      prep('DELETE FROM auth_sessions WHERE user_id = ?').run(user.user_id);
      // Their phones stop getting alerts at once (§3.4, Phase 3): every device, not only the
      // sessions' ones — a subscription whose session was already gone is theirs too.
      prep('DELETE FROM push_subscriptions WHERE user_id = ?').run(user.user_id);
      // Their passkeys go too (2026-12-13 spec §3.4): Face ID on a phone they keep must not sign them in again if they
      // are taken back later. Reactivating brings none back; they add a new one.
      prep('DELETE FROM passkeys WHERE user_id = ?').run(user.user_id);
      // And every other way back in (2026-12-13 easy-staff-sign-in design §4.2): their linked Google / Zoho / Microsoft
      // accounts, their known devices, their new-device alert links, a "Connect …" in flight, and a PC sign-in they
      // approved by QR but that PC has not collected yet. Their typed sign-in emails stay (the owner's own words) and
      // match only an active person.
      prep('DELETE FROM linked_identities WHERE user_id = ?').run(user.user_id);
      prep('DELETE FROM known_devices WHERE user_id = ?').run(user.user_id);
      prep('DELETE FROM signin_alerts WHERE user_id = ?').run(user.user_id);
      prep('DELETE FROM oauth_states WHERE user_id = ?').run(user.user_id);
      prep("UPDATE qr_logins SET state = 'denied', decided = ? WHERE approver_id = ? AND state IN ('waiting', 'approved')").run(now(), user.user_id);
      // Their sign-in links stop working and an approval waiting to be collected is withdrawn
      // (2026-12-13 spec §2.5): a decoy has neither. Before the decoy step below, which is what
      // still finds their rows by user_id.
      prep('UPDATE auth_challenges SET link_hash = NULL, approved_at = NULL WHERE user_id = ?').run(user.user_id);
      // Their codes become decoys rather than vanishing: a deleted row would answer
      // 'no_request' where a stranger's challenge answers 'bad_code', telling whoever holds
      // the nonce that this number was on the team (see dashboard/auth.mjs).
      prep('UPDATE auth_challenges SET user_id = NULL WHERE user_id = ?').run(user.user_id);
      return getUser(user.user_id);
    });
  }

  function reactivateUser(userId) {
    return transaction(() => {
      const user = getUser(userId);
      if (!user) throw new TeamError('not_found');
      prep('UPDATE users SET active = 1, deactivated = NULL WHERE user_id = ?').run(user.user_id);
      // Back with no passkey (spec §3.4): normally none is left, but one kept by a deactivation under older code (a
      // rollback) must not sign them in again. They add a new one. A member who is already active (a second tap, an old
      // tab) keeps theirs.
      if (!user.active) prep('DELETE FROM passkeys WHERE user_id = ?').run(user.user_id);
      return getUser(user.user_id);
    });
  }

  function setRole(userId, role) {
    if (!ROLES.includes(role)) throw new TeamError('bad_role');
    return transaction(() => {
      const user = getUser(userId);
      if (!user) throw new TeamError('not_found');
      if (user.role === 'owner' && role !== 'owner' && user.active && activeOwners() <= 1) throw new TeamError('last_owner');
      prep('UPDATE users SET role = ? WHERE user_id = ?').run(role, user.user_id);
      return getUser(user.user_id);
    });
  }

  const touchLogin = (userId) => prep('UPDATE users SET last_login = ? WHERE user_id = ?').run(now(), String(userId ?? ''));

  /* -------------------- never a client -------------------- */

  function addNever({ phone, note = null, by = null } = {}) {
    const digits = cleanPhone(phone);
    if (!digits) throw new TeamError('bad_phone');
    const cleanNote = typeof note === 'string' && note.trim() ? note.trim().slice(0, MAX_NEVER_NOTE) : null;
    prep('INSERT OR REPLACE INTO never_list (phone_e164, note, added_by, ts) VALUES (?,?,?,?)').run(digits, cleanNote, by, now());
    return plain(prep('SELECT * FROM never_list WHERE phone_e164 = ?').get(digits));
  }
  function removeNever(phone) {
    const digits = cleanPhone(phone);
    return digits ? prep('DELETE FROM never_list WHERE phone_e164 = ?').run(digits).changes === 1 : false;
  }
  const listNever = () => prep('SELECT * FROM never_list ORDER BY ts DESC').all().map(plain);

  /**
   * True for any team number (active or not) and any never-list number. Normalises
   * whatever it is given first, so a loosely formatted number still matches; anything
   * that does not parse as a phone number is `false`, never a thrown error. The one
   * exception is the owner's own number while his test switch is in force (`ownerTest`
   * above): then only the never list counts for it.
   */
  function isExcludedPhone(phone) {
    const digits = normalisePhone(phone);
    if (!digits) return false;
    const member = digits !== exceptPhone() && prep('SELECT 1 FROM users WHERE phone_e164 = ?').get(digits);
    return Boolean(member || prep('SELECT 1 FROM never_list WHERE phone_e164 = ?').get(digits));
  }

  /* -------------------- switches -------------------- */

  function getSetting(key) {
    const row = prep('SELECT value FROM settings WHERE key = ?').get(String(key));
    return row ? row.value : (SETTINGS_DEFAULTS[key] ?? null);
  }
  function setSetting(key, value, { by = null } = {}) {
    if (!Object.hasOwn(SETTINGS_DEFAULTS, key)) throw new TeamError('bad_setting');
    const allowed = SETTINGS_ALLOWED[key];
    const v = String(value);
    if (allowed && !(Array.isArray(allowed) ? allowed.includes(v) : allowed.test(v))) throw new TeamError('bad_setting_value');
    prep(`INSERT INTO settings (key, value, updated, updated_by) VALUES (?,?,?,?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated, updated_by = excluded.updated_by`)
      .run(String(key), String(value), now(), by);
    return getSetting(key);
  }
  /**
   * Sets `key` to `value` (as setSetting does) and runs `fn` in ONE transaction (T28 fix round 3, Codex 1): both stay only
   * when the setting reads back as `value` and `fn` then answers anything but false. A write that reads back otherwise
   * (the store ignored it without an error: fix round 4, Codex 1) never runs `fn`; it and an `fn` that answers false
   * leave nothing (rolled back), and the answer is false. True when it committed. A throw of the write, of `fn` or of
   * the commit rolls everything back and is thrown again (never answered false). The website's month alert (lib/brain.mjs
   * webMonthAlert) writes its marker and queues the owner note this way, so a failed note, a failed write or a crash
   * between the two never leaves the marker without the note. Never inside another transaction (it would join it and
   * could not roll back alone): refused (TeamError in_transaction).
   */
  function setSettingWith(key, value, fn, { by = null } = {}) {
    if (db.isTransaction) throw new TeamError('in_transaction');
    const undo = new TeamError('not_done');
    try {
      return transaction(() => {
        if (setSetting(key, value, { by }) !== String(value)) throw undo;
        if (fn() === false) throw undo;
        return true;
      }, { immediate: true });
    } catch (err) {
      if (err === undo) return false;
      throw err;
    }
  }
  /**
   * Adds `micro` (micro-USD) to both restart-safe spend counters, `brain_usd_day` for `day` and `brain_usd_month` for
   * `month`, in ONE transaction, each with one SQL statement that adds to the stored value (ADD_SPEND_SQL), never a
   * read in code and a write after it, so no stale read can undo it (T28: the website chat counts each request at its
   * most before it is sent, lib/brain.mjs). Both counters take it or neither does: an add that would bring either to the
   * 15-digit cap is refused whole (TeamError spend_cap, nothing written). A counter that holds another day or
   * month, or none, starts this period at `micro`. A value that is not `<period>:<digits>` (SPEND_SHAPE) is never
   * read as 0 or written over: the add is refused whole (TeamError spend_unreadable, nothing written; fix round 3).
   * Returns the new totals { dayMicro, monthMicro }. Only route web calls it: WhatsApp and email keep their own save
   * (setSetting).
   */
  function addBrainSpend({ day, month, micro, by = null } = {}) {
    const add = Number(micro);
    if (!Number.isSafeInteger(add) || add < 0 || add > MAX_SPEND_MICRO) throw new TeamError('bad_setting_value');
    const parts = [['brain_usd_day', String(day ?? '')], ['brain_usd_month', String(month ?? '')]];
    for (const [key, period] of parts) if (!SETTINGS_ALLOWED[key].test(`${period}:${add}`)) throw new TeamError('bad_setting_value');
    const ts = now();
    const values = transaction(() => {
      // Read inside the same IMMEDIATE transaction as the add: no other write can come between them.
      for (const [key] of parts) {
        const row = prep('SELECT value FROM settings WHERE key = ?').get(key);
        if (row && !SPEND_SHAPE[key].test(String(row.value ?? ''))) throw new TeamError('spend_unreadable');
      }
      const out = parts.map(([key, period]) => prep(ADD_SPEND_SQL).get({ key, period, micro: add, ts, by }).value);
      // A total at the cap was clipped by the statement (or is the cap): the request is refused whole, so the throw rolls
      // both counters back and neither is charged (Codex 2, 7 Dec: the other counter used to keep its part).
      for (const v of out) if (Number(/:(\d{1,15})$/.exec(String(v))?.[1]) >= MAX_SPEND_MICRO) throw new TeamError('spend_cap');
      return out;
    }, { immediate: true });
    const [dayMicro, monthMicro] = values.map((v, i) => {
      const m = /:(\d{1,15})$/.exec(String(v));
      if (!m || !SETTINGS_ALLOWED[parts[i][0]].test(String(v))) throw new TeamError('bad_setting_value');
      return Number(m[1]);
    });
    return { dayMicro, monthMicro };
  }
  /**
   * Stop everything: each STOP_ALL_KEYS switch that is on becomes '0', written by `stop-all:<userId>`, in one
   * transaction (all or nothing). Returns the keys it wrote; one already off is not rewritten, so its "who" stays
   * (a system pause of Reach or the assistant's breaker keeps its 'system' mark, and Reach's stamp with it).
   * The one exception is the assistant off by a person (or never set): the chats under test still answer then
   * (lib/dana-wa.mjs), and only the stop-all mark holds them too, so it is written ('0' again) and returned.
   */
  const stopAll = ({ by } = {}) => {
    const id = typeof by === 'string' ? by : '';
    if (!id || id.length > 64) throw new TeamError('bad_user');
    // IMMEDIATE: the read of each switch and its write hold the write lock together, like setSettingWith.
    return transaction(() => {
      const off = [];
      for (const key of STOP_ALL_KEYS) {
        if (getSetting(key) !== '1' && !(key === 'dana_enabled' && danaOffByPerson())) continue;
        setSetting(key, '0', { by: `stop-all:${id}` });
        off.push(key);
      }
      return off;
    }, { immediate: true });
  };
  /** The assistant is off, but not by the breaker ('system') nor by Stop everything: chats under test still answer. */
  function danaOffByPerson() {
    const row = prep('SELECT value, updated_by FROM settings WHERE key = ?').get('dana_enabled');
    if (row?.value === '1') return false;
    const who = String(row?.updated_by ?? '');
    return who !== 'system' && !who.startsWith('stop-all:');
  }
  /** Fail closed: only an exact `'1'` is ON. Anything else — including old or corrupt data — is OFF. */
  const sendingEnabled = () => getSetting('sending_enabled') === '1';
  /** Replies to clients from the dashboard: fails closed the same way, and ships off. */
  const repliesEnabled = () => getSetting('inbox_replies') === '1';
  /** Dana on WhatsApp: fails closed like the other two, and ships off (P4-3). */
  const danaEnabled = () => getSetting('dana_enabled') === '1';
  /**
   * Any switch, read the same fail-closed way: true only for a key in SWITCH_KEYS whose
   * stored value is exactly '1'. A marker, an unknown key or corrupt data is off.
   */
  const isOn = (key) => SWITCH_KEYS.includes(key) && getSetting(key) === '1';
  // The full-automation switches (DESIGN §5.1). Live code reads each one now (2026-12-11), except the two
  // mail switches, email_replies and owner_mail_copy: email is still being built, so those two change nothing yet.
  const ownInboxEnabled = () => isOn('own_inbox');
  const ownerAsClientEnabled = () => isOn('owner_as_client');
  const calendarBookingEnabled = () => isOn('calendar_booking');
  const ownerNotesEnabled = () => isOn('owner_notes');
  const emailRepliesEnabled = () => isOn('email_replies');
  const ownerMailCopyEnabled = () => isOn('owner_mail_copy');
  const danaBrainEnabled = () => isOn('dana_brain');
  /** Bona Reach plans its daily list (lib/reach/index.mjs); a dry run (`#dana reach dry`) needs no switch. */
  const reachEnabled = () => isOn('reach_enabled');
  /**
   * The Bona controls (2026-12-11 design §3): the website AI chat (index.mjs chat routes), lead data to ad platforms
   * (lib/fanout.mjs), the Telegram hand-off (lib/telegram-handoff.mjs) and the 08:00 summary (lib/daily-summary.mjs).
   * Each module reads its switch when it acts, so the Team page's change applies at once.
   */
  const webChatEnabled = () => isOn('web_chat_enabled');
  const adDataEnabled = () => isOn('ad_data_enabled');
  const telegramHandoffEnabled = () => isOn('telegram_handoff');
  const dailySummaryEnabled = () => isOn('daily_summary');
  /**
   * The `reach_enabled` row's `updated` (ms) as text, '0' when it was never written. The Team page's Bona Reach form
   * carries it, and a post that would change the switch with a stamp that is no longer the row's is refused
   * (lib/dashboard/routes.mjs: a stale page, or one sent again after a system pause, must not switch it). Throws when it cannot be read.
   */
  const reachStamp = () => String(Number(prep('SELECT updated FROM settings WHERE key = ?').get('reach_enabled')?.updated ?? 0) || 0);
  /** The same stamp for `dana_enabled`: the "Back to test chats only" form carries it (lib/dashboard/routes.mjs). Throws when unreadable. */
  const danaStamp = () => String(Number(prep('SELECT updated FROM settings WHERE key = ?').get('dana_enabled')?.updated ?? 0) || 0);
  /**
   * True while Bona Reach is off because the system paused it (lib/reach/send.mjs writes '0' by 'system'), not because
   * an owner turned it off: the Team page says so. Fails closed to false (no row, another writer, an unreadable row).
   */
  const reachPausedBySystem = () => {
    try {
      const row = prep('SELECT value, updated_by FROM settings WHERE key = ?').get('reach_enabled');
      return row?.value === '0' && row?.updated_by === 'system';
    } catch { return false; }
  };
  /**
   * Who last wrote a setting, for the Team page (2026-12-11): { by: 'person' | 'system' | 'stop-all' | 'unknown', name,
   * at } or null when it was never written. 'system' is the Dana breaker (dana-wa.mjs) or the Reach pause
   * (reach/send.mjs); 'stop-all' is a write marked `stop-all:<user_id>`, the mark of the Stop everything button;
   * 'unknown' is a write that named nobody. `name` is null for a user no longer in the table. Never throws.
   */
  const changedBy = (key) => {
    try {
      const row = prep('SELECT updated, updated_by FROM settings WHERE key = ?').get(String(key));
      const at = Number(row?.updated);
      if (!row || !Number.isSafeInteger(at) || at <= 0) return null;
      const raw = String(row.updated_by ?? '');
      const nameOf = (id) => prep('SELECT name FROM users WHERE user_id = ?').get(id)?.name ?? null;
      if (raw === 'system') return { by: 'system', name: null, at };
      if (raw === '') return { by: 'unknown', name: null, at };
      if (raw.startsWith('stop-all:')) return { by: 'stop-all', name: nameOf(raw.slice('stop-all:'.length)), at };
      return { by: 'person', name: nameOf(raw), at };
    } catch { return null; }
  };
  /**
   * Since when the AI service has not answered (ms), or null while it is fine: the `brain_out`
   * marker. A value that is not a safe whole number a clock can show reads as null, so the
   * Team page never claims an outage "since —" from junk.
   */
  function brainOutSince() {
    const v = getSetting('brain_out');
    const n = Number(v);
    return typeof v === 'string' && /^\d{1,16}$/.test(v) && Number.isSafeInteger(n) && n > 0 && n <= MAX_INSTANT_MS ? n : null;
  }

  /**
   * The eleven PC keys for the mirror: each value as stored, else its default; a switch that is damaged reads '0' (the PC
   * reads anything but '1' as off), the number '' (its default). `revision` is the newest `updated` of the stored
   * rows, as digits ('0' while none is stored), so it moves whenever one of the eleven is written.
   */
  function pcSwitches() {
    const rows = prep(`SELECT key, value, updated FROM settings WHERE key IN (${PC_KEYS.map(() => '?').join(',')})`).all(...PC_KEYS);
    const stored = new Map(rows.map((r) => [r.key, r]));
    let newest = 0;
    const switches = {};
    for (const key of PC_KEYS) {
      const row = stored.get(key);
      const at = Number(row?.updated);
      if (Number.isSafeInteger(at) && at > newest) newest = at;
      const allowed = SETTINGS_ALLOWED[key];
      const value = row ? String(row.value ?? '') : SETTINGS_DEFAULTS[key];
      switches[key] = allowed.test ? (allowed.test(value) ? value : SETTINGS_DEFAULTS[key]) : (allowed.includes(value) ? value : '0');
    }
    return { revision: String(newest), switches };
  }
  /**
   * Keeps the mirror's report in the ONE row `pc_switch_report` (never a person, never audited as one). Strict: exactly
   * { revision, applied, local_off }, a digits revision, `applied` a plain object of known PC keys with values their
   * allow-list takes, `local_off` a list of known PC keys without repeats. Anything else: TeamError bad_report, nothing stored.
   * The row's `updated` is the time received.
   */
  function savePcReport(report) {
    const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    const bad = () => new TeamError('bad_report');
    if (!isObj(report) || Object.keys(report).sort().join() !== 'applied,local_off,revision') throw bad();
    const { revision, applied, local_off: localOff } = report;
    if (typeof revision !== 'string' || !/^\d{1,20}$/.test(revision) || !isObj(applied) || !Array.isArray(localOff)) throw bad();
    for (const [key, value] of Object.entries(applied)) {
      const allowed = SETTINGS_ALLOWED[key];
      if (!PC_KEYS.includes(key) || typeof value !== 'string' || !(allowed.test ? allowed.test(value) : allowed.includes(value))) throw bad();
    }
    if (localOff.length > PC_KEYS.length || new Set(localOff).size !== localOff.length || !localOff.every((k) => PC_KEYS.includes(k))) throw bad();
    setSetting('pc_switch_report', JSON.stringify({ revision, applied, local_off: localOff }), { by: 'pc-mirror' });
  }
  /** The last report with the time it was received, or null (none yet, or a row that does not read back as a report). */
  function pcReport() {
    try {
      const row = prep('SELECT value, updated FROM settings WHERE key = ?').get('pc_switch_report');
      const at = Number(row?.updated);
      if (!row || !row.value || !Number.isSafeInteger(at) || at <= 0) return null;
      const v = JSON.parse(row.value);
      if (!SETTINGS_ALLOWED.pc_switch_report.test(row.value)) return null;
      return { at, revision: v.revision, applied: v.applied, local_off: v.local_off };
    } catch { return null; }
  }
  /** Is this report older than PC_REPORT_STALE_MS? Both times are this API's clock: `at` is when the report was received. */
  const pcReportStale = (report) => Boolean(report) && now() - report.at > PC_REPORT_STALE_MS;
  /** When the mirror's last report came (ms), only while that report is stale; else null (a fresh report, or none yet). */
  function pcStaleSince() {
    const report = pcReport();
    return pcReportStale(report) ? report.at : null;
  }
  /**
   * What the Team page says per PC key: 'none' (no report yet), 'confirmed' (the report's value equals the current one
   * and it came after the key's last change; `at` is when), or 'waiting'; `localOff` when the report saw its local stop file.
   * While the last report is stale, every key is 'stale' instead: `at` is when that report came, and `waiting` says that
   * it did not confirm the key. So a mirror that has stopped never reads as "confirmed".
   */
  function pcStatuses(keys) {
    const report = pcReport();
    const stale = pcReportStale(report);
    const now_ = pcSwitches().switches;
    const out = {};
    for (const key of keys) {
      if (!report) { out[key] = { state: 'none', at: null, localOff: false }; continue; }
      const changed = Number(prep('SELECT updated FROM settings WHERE key = ?').get(key)?.updated);
      const lastChange = Number.isSafeInteger(changed) && changed > 0 ? changed : 0;
      const ok = Object.hasOwn(report.applied, key) && report.applied[key] === now_[key] && report.at > lastChange;
      const localOff = report.local_off.includes(key);
      out[key] = stale
        ? { state: 'stale', at: report.at, waiting: !ok, localOff }
        : { state: ok ? 'confirmed' : 'waiting', at: ok ? report.at : null, localOff };
    }
    return out;
  }

  return {
    pcSwitches, savePcReport, pcReport, pcStatuses, pcStaleSince,
    ensureOwner, getUser, getUserByPhone, listUsers, addUser, deactivateUser, reactivateUser, setRole, touchLogin,
    addNever, removeNever, listNever, isExcludedPhone, exceptLid,
    getSetting, setSetting, setSettingWith, addBrainSpend, stopAll, sendingEnabled, repliesEnabled, danaEnabled,
    isOn, ownInboxEnabled, ownerAsClientEnabled, calendarBookingEnabled, ownerNotesEnabled, emailRepliesEnabled,
    ownerMailCopyEnabled, danaBrainEnabled, reachEnabled, reachPausedBySystem, reachStamp, danaStamp, changedBy,
    webChatEnabled, adDataEnabled, telegramHandoffEnabled, dailySummaryEnabled, brainOutSince,
  };
}

/* -------------------- @lid learning (2026-09-27 carryover, §3.5) -------------------- */

/**
 * Prepared statements for `learnTeamLid`/`isTeamLid`, cached per `store.db` (the raw
 * `node:sqlite` connection) rather than re-prepared on every poller tick — the two
 * statement texts below are the only ones either function ever runs, so one prepare per
 * connection is all this needs. Keyed by a `WeakMap` so a connection that is closed and
 * discarded takes its cache with it; nothing here is ever cleared by hand.
 */
const lidStatements = new WeakMap();
function lidStmt(rawDb, sql) {
  let cache = lidStatements.get(rawDb);
  if (!cache) { cache = new Map(); lidStatements.set(rawDb, cache); }
  let stmt = cache.get(sql);
  if (!stmt) { stmt = rawDb.prepare(sql); cache.set(sql, stmt); }
  return stmt;
}

/**
 * A privacy-mode `@lid` chat carries no phone number of its own — WhatsApp only ever
 * links it to one through `jidAlt` on a message that also shows the real jid. The
 * WhatsApp poller calls this the moment it sees that pairing for a number that is on
 * the team, so a later message arriving as the lid ALONE can still be matched to the
 * same person. Deliberately the only door in: nothing here ever turns a lid's own
 * digits into a phone number.
 *
 * Plain functions, not part of `createTeam()` — the poller has the store (`db.mjs`'s
 * `openDb()`) but not a `team` instance, and this is the one place it needs a `users`
 * write.
 *
 * @param {ReturnType<import('./db.mjs').openDb>} store
 * @returns {boolean} true when a row was actually updated (false for an unknown phone,
 *   a missing lid, or a lid this phone is already recorded under)
 */
export function learnTeamLid(store, phone, lid) {
  const digits = normalisePhone(phone);
  if (!digits || !lid) return false;
  const { changes } = lidStmt(store.db, 'UPDATE users SET wa_lid = ? WHERE phone_e164 = ? AND (wa_lid IS NULL OR wa_lid != ?)')
    .run(String(lid), digits, String(lid));
  return changes > 0;
}

/**
 * True when `lid` was learned as a team member's id by `learnTeamLid`. Never-list
 * numbers are not covered — they have no row in `users` to attach a lid to, so a
 * lid-only chat from one stays in the poller's logged, uncheckable gap.
 * @param {ReturnType<import('./db.mjs').openDb>} store
 */
export function isTeamLid(store, lid) {
  if (!lid) return false;
  return Boolean(lidStmt(store.db, 'SELECT 1 FROM users WHERE wa_lid = ?').get(String(lid)));
}

/**
 * The phone number in a jid, read the way lib/wa-poller.mjs `jidsOf` reads it (and so the
 * way ingest does): any jid that is not a lid, a group or a broadcast, device suffix
 * stripped. `jidsOf` itself is not imported: the poller imports this file.
 */
function phoneOfJid(jid) {
  if (typeof jid !== 'string' || !jid) return null;
  if (jid.endsWith('@lid') || jid.endsWith('@g.us') || jid.endsWith('@broadcast')) return null;
  return normalisePhone(bareJid(jid));
}

/**
 * True when a lead's chat is a team member's (active or not) or a never-list number's,
 * however the row holds it: its phone, the number in its phone jid, or a lid learned as
 * a colleague's by `learnTeamLid`. The Bona inbox's one exclusion test (§3.5, P2-7): the
 * dashboard routes refuse such a chat, ingest refuses its records, and the daily upkeep
 * takes it out of the inbox. A lid's own digits are an opaque id, never read as a phone
 * number. While the owner's test switch is in force, his own users-row lid is not a
 * colleague's (`team.exceptLid()`, 2026-11-27 DESIGN §3.2): the same exception his number gets
 * in `isExcludedPhone`. isTeamLid itself is unchanged.
 *
 * It decides from the identifier fields of the object it is handed — `phone_e164`,
 * `wa_jid`, `wa_lid` — and nothing else: it never reads the row again by `lead_id`.
 * Ingest calls it with per-identifier views of a lead (the row as if it held one number
 * or lid a record names), and a re-read would answer for the stored row instead.
 *
 * @param {ReturnType<typeof createTeam>} team
 * @param {ReturnType<import('./db.mjs').openDb>} store
 * @param {{ phone_e164?: string|null, wa_jid?: string|null, wa_lid?: string|null }|null} lead
 */
export function isExcludedLead(team, store, lead) {
  if (!lead) return false;
  if (team.isExcludedPhone(lead.phone_e164) || team.isExcludedPhone(phoneOfJid(lead.wa_jid))) return true;
  if (!isTeamLid(store, lead.wa_lid)) return false;
  const except = typeof team.exceptLid === 'function' ? team.exceptLid() : null;
  return !(except && lead.wa_lid === except);
}
