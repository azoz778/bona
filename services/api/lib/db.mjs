/**
 * The Bona store: one SQLite file (`${BONA_DATA}/bona.db`) behind `node:sqlite`.
 *
 * Everything the tracking stack shares lives here — visitor sessions and their
 * touch bundles, first-party events, leads with their touchpoints and pipeline
 * stage, the WhatsApp poller's cursor, ad spend, the ad-platform fan-out queue and
 * the dashboard's login state. The in-memory `store.mjs` stays what it is (live
 * chat/call context with a two-hour life); this file is the durable half.
 *
 * Every helper is synchronous, takes and returns plain objects with the column
 * names of the table, and (de)serialises the JSON columns at the boundary. Rows
 * never leave as null-prototype objects. Migrations are keyed by `PRAGMA
 * user_version` and are idempotent — opening the file twice is a no-op.
 *
 * The file holds personal data: it is created 0600 inside a 0700 directory, and
 * WAL/shm side files inherit that mode from SQLite. Since schema v4 it also holds
 * the WhatsApp transcripts of the Bona inbox chats (`wa_messages`) and the text of
 * the team's replies (`wa_outbox`) — the most sensitive personal data in it. They
 * are kept 5 years after a chat's last message (the retention purge in
 * lib/inbox/store.mjs); a login code's outbox row never carries its text. Since v5 it
 * holds push subscription endpoints (bearer URLs for a member's device; never logged).
 * Since v8 it holds the owner-notes ledger (codes only, never a note's text) and the
 * viewing bookings (a lead id, a listing, a time and the calendar event's id). Since v11 it holds the team's
 * passkeys (credential ids and public keys: nothing that signs anyone in on its own; never logged). Since v12 it holds
 * the calls (lib/calls.mjs): caller numbers, transcripts and summaries; the recordings are files beside it. Since
 * v13 it holds the team's sign-in emails, linked Google / Zoho / Microsoft accounts (provider, subject, the email shown
 * at link time), their known devices (a cookie's hash and a label) and 90 days of sign-in history (never logged). Since v14
 * it holds the `ai_*` views the owner's Claude app reads (through the bridge, the file opened read-only) and the log of the
 * actions Claude took (`mcp_action_log`: ids, codes and results, never a message's text). Since v15 (the Call button,
 * 2026-12-18) a call says whether it was to Bona or placed by Bona (`calls.direction`), and `ai_switches` lists
 * `phone_dial` too.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { randomId } from './store.mjs';
import { matchesPerson } from './fold.mjs';

export const SCHEMA_VERSION = 18;

export const STAGES = ['new', 'contacted', 'qualified', 'viewing', 'offer', 'negotiation', 'won', 'lost'];
export const FANOUT_DESTS = ['meta', 'ga4', 'snap', 'tiktok'];
export const FANOUT_STATUSES = ['pending', 'sent', 'failed', 'skipped'];

/**
 * `${prefix}-${base36 time}-${12 hex}`: sortable by time. 6 random bytes, like the other ids here (NOTE-, NB-): with
 * 2 bytes two ids made in the same millisecond clashed on a UNIQUE id in CI (runs 282 and 289, 23 Dec 2026).
 */
export function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${randomId(6)}`;
}

const sha256 = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex');

/** The hash `auth_sessions.token_hash` holds for a session token (push subscriptions are bound to it). */
export const tokenHash = (token) => sha256(token ?? '');

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

/** ISO 8601 UTC text (whole seconds) of a ms time column, NULL for NULL: the views' `*_at` columns. */
const isoOf = (col) => `strftime('%Y-%m-%dT%H:%M:%SZ', ${col} / 1000, 'unixepoch')`;
/**
 * One text field of a JSON column, else NULL. json_extract and json_type raise on malformed JSON and SQLite promises no order
 * for the two sides of an AND (see v4), so validity is asked first, in a CASE: a damaged row never makes a view raise.
 */
const jsonText = (col, key) => `CASE WHEN json_valid(${col}) THEN CASE WHEN json_type(${col}, '$.${key}') = 'text' THEN json_extract(${col}, '$.${key}') END END`;
/**
 * The owner's on/off switches and their defaults as of v14 (lib/team.mjs SWITCH_KEYS, SETTINGS_DEFAULTS; written out here,
 * not imported: team.mjs imports this file). test/ai-views.test.mjs pins it to SWITCH_KEYS: a later switch needs a migration
 * that recreates `ai_switches`.
 */
const AI_SWITCH_DEFAULTS = [
  ['sending_enabled', '1'], ['inbox_replies', '0'], ['dana_enabled', '0'], ['own_inbox', '0'], ['owner_as_client', '0'],
  ['calendar_booking', '0'], ['owner_notes', '1'], ['email_replies', '0'], ['owner_mail_copy', '1'], ['dana_brain', '0'],
  ['reach_enabled', '0'], ['web_chat_enabled', '1'], ['ad_data_enabled', '1'], ['telegram_handoff', '0'], ['daily_summary', '1'],
  ['phone_ai_enabled', '1'], ['phone_voice_eleven', '0'], ['post_instagram', '1'], ['post_facebook', '1'], ['post_tiktok', '1'],
  ['post_linkedin', '1'], ['cold_email_enabled', '1'], ['intake_enabled', '1'], ['call_alert', '1'], ['mcp_writes', '0'], ['mcp_sends', '0'],
];
/** v15 (the Call button, 2026-12-18 design D5): the switch `phone_dial` joins, off by default. */
const AI_SWITCH_DEFAULTS_V15 = [...AI_SWITCH_DEFAULTS, ['phone_dial', '0']];
/** v16 (files and the property picker in the inbox, 2026-12-21): three switches join, all off by default. */
const AI_SWITCH_DEFAULTS_V16 = [...AI_SWITCH_DEFAULTS_V15, ['inbox_attach', '0'], ['inbox_picker', '0'], ['bot_brochure_ask', '0']];
/** The `ai_switches` view over a list of [key, default]: v14 created it, v15 recreates it with one switch more. */
const aiSwitchesView = (defaults) => `
        WITH defaults(key, default_value) AS (VALUES ${defaults.map(([k, v]) => `('${k}', '${v}')`).join(', ')})
        SELECT d.key, CASE WHEN COALESCE(s.value, d.default_value) = '1' THEN 1 ELSE 0 END AS is_on,
          CASE WHEN d.default_value = '1' THEN 1 ELSE 0 END AS default_on,
          s.updated AS changed, ${isoOf('s.updated')} AS changed_at,
          CASE WHEN s.key IS NULL THEN NULL WHEN COALESCE(s.updated_by, '') = '' THEN 'unknown' WHEN s.updated_by = 'system' THEN 'system'
            WHEN s.updated_by LIKE 'stop-all:%' THEN 'stop-all' ELSE 'person' END AS changed_by
        FROM defaults d LEFT JOIN settings s ON s.key = d.key`;
/** The dashboard's waiting rule as v14 wrote it (first reply and stage only) on a lead row aliased `l`. */
const AI_WAITING = "(l.first_reply_ts IS NULL AND (l.stage IS NULL OR l.stage NOT IN ('won','lost')))";
/**
 * v17: the dashboard's waiting rule (WAITING_WHERE below) on a lead row aliased `l`. A chat the owner threw out
 * (`inbox_state` 'out': Not a client, every `leaveInbox`) is not waiting. `IS NULL OR` is needed: `NULL <> 'out'` is NULL.
 */
const AI_WAITING_V17 = "(l.first_reply_ts IS NULL AND (l.stage IS NULL OR l.stage NOT IN ('won','lost')) AND (l.inbox_state IS NULL OR l.inbox_state <> 'out'))";
/** The `ai_leads` view under one waiting rule: v14 created it, v17 recreates it with the rule that leaves out a thrown-out chat. */
const aiLeadsView = (waiting) => `
        SELECT l.lead_id, l.created, ${isoOf('l.created')} AS created_at, l.updated, ${isoOf('l.updated')} AS updated_at,
          l.name, l.phone_e164, (l.wa_jid IS NOT NULL OR l.wa_lid IS NOT NULL) AS on_whatsapp,
          l.channel, l.source, l.medium, l.campaign, l.campaign_id, l.content, l.match_method, l.listing_id,
          l.interest, l.budget, l.timeline, l.district, l.language, l.notes,
          l.stage, l.stage_ts, l.value_sar, l.first_inbound_ts, ${isoOf('l.first_inbound_ts')} AS first_inbound_at,
          l.first_reply_ts, ${isoOf('l.first_reply_ts')} AS first_reply_at, l.legacy_id, l.consent_ads, l.consent_analytics,
          l.inbox_state, l.inbox_since, l.inbox_via, l.handler_user_id, (SELECT u.name FROM users u WHERE u.user_id = l.handler_user_id) AS handler_name,
          l.last_msg_ts, ${isoOf('l.last_msg_ts')} AS last_msg_at, l.needs_human, l.last_human_out_ts,
          l.dana_off, l.dana_test, l.dana_introduced, l.dana_hold_until, l.dana_hold_reason,
          CASE WHEN ${waiting} THEN 1 ELSE 0 END AS waiting,
          CASE WHEN ${waiting} THEN COALESCE(l.first_inbound_ts, l.created) END AS wait_since,
          CASE WHEN ${waiting} THEN ${isoOf('COALESCE(l.first_inbound_ts, l.created)')} END AS wait_since_at,
          EXISTS (SELECT 1 FROM never_list n WHERE n.phone_e164 = l.phone_e164) AS on_never_list,
          EXISTS (SELECT 1 FROM users u WHERE u.phone_e164 = l.phone_e164) AS is_team_number
        FROM leads l`;
/** lib/inbox/store.mjs RETENTION_MS (5 years; not imported: the inbox store imports this file). A test pins it. */
const AI_RETENTION_MS = Math.round(5 * 365.25 * 86_400_000);
/**
 * The chat of lead `col` is one the owner threw out, so its words are not shown (as the dashboard shows none): out of the
 * inbox (Not a client, a never-list or colleague number, the owner's test switched off: every `leaveInbox`, which purges
 * the transcript), or a number on the never list or a team member's (hidden at once, before the daily sweep purges it).
 */
const aiChatHidden = (col) => `EXISTS (SELECT 1 FROM leads hl WHERE hl.lead_id = ${col} AND (hl.inbox_state = 'out'
  OR EXISTS (SELECT 1 FROM never_list hn WHERE hn.phone_e164 = hl.phone_e164)
  OR EXISTS (SELECT 1 FROM users hu WHERE hu.phone_e164 = hl.phone_e164)))`;
/** Reach contacts of one plan day in one status (ai_reach). */
const reachCount = (status) => `(SELECT COUNT(*) FROM reach_contacts c WHERE c.plan_day = d.day AND c.status = '${status}') AS ${status}`;

const MIGRATIONS = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY, anon_id TEXT, ref TEXT UNIQUE, started INTEGER, last_seen INTEGER, pages INTEGER, locale TEXT,
        first_touch TEXT, last_touch TEXT, fbp TEXT, fbc TEXT, ga_client_id TEXT, ga_session_id TEXT, scid TEXT, ttp TEXT,
        ip TEXT, ua TEXT, country TEXT, consent_analytics INTEGER, consent_ads INTEGER
      );
      CREATE INDEX IF NOT EXISTS sessions_anon ON sessions(anon_id);
      CREATE INDEX IF NOT EXISTS sessions_last_seen ON sessions(last_seen);

      CREATE TABLE IF NOT EXISTS events (
        event_id TEXT PRIMARY KEY, ts INTEGER, name TEXT, anon_id TEXT, session_id TEXT, lead_id TEXT, listing_id TEXT, path TEXT, props TEXT,
        src_first TEXT, src_last TEXT, ip TEXT, ua TEXT, country TEXT
      );
      CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
      CREATE INDEX IF NOT EXISTS events_listing_name ON events(listing_id, name);
      CREATE INDEX IF NOT EXISTS events_anon ON events(anon_id);
      CREATE INDEX IF NOT EXISTS events_session ON events(session_id);

      CREATE TABLE IF NOT EXISTS leads (
        lead_id TEXT PRIMARY KEY, created INTEGER, updated INTEGER, phone_e164 TEXT UNIQUE, wa_jid TEXT, wa_lid TEXT, name TEXT, channel TEXT,
        source TEXT, medium TEXT, campaign TEXT, campaign_id TEXT, content TEXT, click_ids TEXT, ref TEXT, match_method TEXT,
        session_id TEXT, anon_id TEXT, listing_id TEXT, first_touch TEXT, last_touch TEXT,
        interest TEXT, budget TEXT, timeline TEXT, district TEXT, language TEXT, notes TEXT,
        stage TEXT, stage_ts INTEGER, value_sar REAL, first_inbound_ts INTEGER, first_reply_ts INTEGER, legacy_id TEXT,
        consent_ads INTEGER, consent_analytics INTEGER
      );
      CREATE INDEX IF NOT EXISTS leads_jid ON leads(wa_jid);
      CREATE INDEX IF NOT EXISTS leads_lid ON leads(wa_lid);
      CREATE INDEX IF NOT EXISTS leads_stage ON leads(stage);
      CREATE INDEX IF NOT EXISTS leads_created ON leads(created);
      CREATE INDEX IF NOT EXISTS leads_legacy ON leads(legacy_id);

      CREATE TABLE IF NOT EXISTS touchpoints (
        id TEXT PRIMARY KEY, lead_id TEXT, ts INTEGER, channel TEXT, event_type TEXT, source TEXT, medium TEXT, campaign TEXT, campaign_id TEXT,
        listing_id TEXT, meta TEXT
      );
      CREATE INDEX IF NOT EXISTS touchpoints_lead ON touchpoints(lead_id, ts);

      CREATE TABLE IF NOT EXISTS lead_stage_history (
        id TEXT PRIMARY KEY, lead_id TEXT, stage TEXT, ts INTEGER, actor TEXT, note TEXT
      );
      CREATE INDEX IF NOT EXISTS stage_history_lead ON lead_stage_history(lead_id, ts);

      CREATE TABLE IF NOT EXISTS wa_cursor (instance TEXT PRIMARY KEY, last_ts INTEGER, last_run INTEGER, unmatched INTEGER);
      CREATE TABLE IF NOT EXISTS wa_seen (key_id TEXT PRIMARY KEY, ts INTEGER);
      CREATE INDEX IF NOT EXISTS wa_seen_ts ON wa_seen(ts);

      CREATE TABLE IF NOT EXISTS ad_spend (
        day TEXT, platform TEXT, campaign_id TEXT, campaign_name TEXT, spend_sar REAL, clicks INTEGER, impressions INTEGER,
        PRIMARY KEY (day, platform, campaign_id)
      );

      CREATE TABLE IF NOT EXISTS fanout (
        event_id TEXT, dest TEXT, status TEXT, attempts INTEGER, next_at INTEGER, last_error TEXT, response TEXT, ts INTEGER,
        PRIMARY KEY (event_id, dest)
      );
      CREATE INDEX IF NOT EXISTS fanout_due ON fanout(status, next_at);

      CREATE TABLE IF NOT EXISTS auth_codes (code_hash TEXT PRIMARY KEY, created INTEGER, expires INTEGER, used INTEGER, attempts INTEGER);
      CREATE TABLE IF NOT EXISTS auth_sessions (token_hash TEXT PRIMARY KEY, created INTEGER, expires INTEGER, ua TEXT);
    `,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE ad_spend ADD COLUMN source_spend REAL;
      ALTER TABLE ad_spend ADD COLUMN source_currency TEXT;
      ALTER TABLE ad_spend ADD COLUMN imported_at INTEGER;
    `,
  },
  {
    // Team accounts (2026-09-27 design §3.1). `auth_challenges.user_id` is NULL for the
    // decoy challenge a number that is not on the team receives — see dashboard/auth.mjs.
    // `auth_challenges.phone_key` is an HMAC of the number under a key that lives only in
    // the running process (never stored), so every challenge for one number — real or
    // decoy — can void its predecessors without the file holding a phone-derived value.
    // `auth_codes` stays in the file, unused: migrations here only ever add.
    // `phone_e164` (`users`, and `never_list` below) holds bare international digits
    // without '+', the same convention as `leads.phone_e164`.
    // No foreign keys, by design: users are deactivated, never deleted, so nothing here
    // needs to cascade or be blocked by a reference to a `user_id`.
    // `wa_lid` is nullable and learned, not entered: the WhatsApp poller fills it in the
    // first time it sees this person's phone arrive paired with a privacy-mode `@lid` via
    // `jidAlt` (lib/wa-poller.mjs `learnTeamLid`), so a later message that carries the lid
    // alone can still be recognised as theirs. Never derived from the lid's own digits.
    version: 3,
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        user_id TEXT PRIMARY KEY, name TEXT NOT NULL, phone_e164 TEXT NOT NULL UNIQUE, wa_jid TEXT NOT NULL, wa_lid TEXT,
        role TEXT NOT NULL CHECK (role IN ('owner','staff')), active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
        created INTEGER NOT NULL, last_login INTEGER, deactivated INTEGER
      );
      CREATE INDEX IF NOT EXISTS users_lid ON users(wa_lid);
      CREATE TABLE IF NOT EXISTS auth_challenges (
        challenge_id TEXT PRIMARY KEY, user_id TEXT, code_hash TEXT NOT NULL, nonce_hash TEXT NOT NULL UNIQUE,
        created INTEGER NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0,1)), phone_key TEXT
      );
      CREATE INDEX IF NOT EXISTS auth_challenges_user ON auth_challenges(user_id);
      CREATE INDEX IF NOT EXISTS auth_challenges_phone ON auth_challenges(phone_key);
      CREATE INDEX IF NOT EXISTS auth_challenges_expires ON auth_challenges(expires);
      ALTER TABLE auth_sessions ADD COLUMN user_id TEXT;
      CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id);
      CREATE TABLE IF NOT EXISTS audit_log (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, user_id TEXT, action TEXT NOT NULL, target TEXT, meta TEXT);
      CREATE INDEX IF NOT EXISTS audit_ts ON audit_log(ts);
      CREATE TABLE IF NOT EXISTS never_list (phone_e164 TEXT PRIMARY KEY, note TEXT, added_by TEXT, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT, updated INTEGER, updated_by TEXT);
    `,
  },
  {
    // The Bona inbox (2026-09-27 design §4.1–4.2, Phase 2). Whether the team may read a
    // chat is STORED on the lead (`inbox_state`: 'in' | 'unsure' | 'out', NULL = not decided
    // yet) and never re-derived from the match rules, so a lead that was only guessed (the
    // word "bona", the ±15-min click window) cannot drift into the inbox later through the
    // `phone` rule. `needs_human` is Phase 4's hand-over flag; any human reply clears it.
    // `history_from` is the chat's durable history floor: nothing older than it is ever stored
    // for that chat, whichever read brings it (the poller, a join's history, a thread refresh,
    // the daily catch-up). A join sets it — 24 h before the joining message for an automatic
    // join, 30 days back for the owner's Move and Add — and leaving the inbox clears it.
    // `wa_messages` holds the transcripts of `in` chats only; only the client writes `in`,
    // and everyone on the owner's side writes `out`, which a CHECK holds. `wa_outbox` is
    // every send from the owner's number through lib/wa-send.mjs, and its rolling-24 h
    // count is the daily cap, so a restart cannot reset it. A login `code` row never holds
    // its text (the code itself is only ever stored hashed, in auth_challenges); that is a
    // CHECK too, because SQLite cannot add one to a table later without rebuilding it.
    // `wa_gaps` is a message the poller could not read: the thread says so instead of
    // silently skipping it. Their text keys are NOT NULL because a rowid table's TEXT
    // PRIMARY KEY otherwise takes NULL, as many times as it is given one.
    // The two UPDATEs place the leads that already exist (P2-13). Certain → `in`, counted
    // from the day the lead was created: a Ref code, real ad evidence on the lead_created
    // touchpoint's `ad_meta` (D15; the same test as lib/inbox/eligibility.mjs `hasAdEvidence`:
    // a click id, a conversion source, the ctwa_ad entry point or an ad source type — every
    // live ad_meta lead on 2026-09-29 came from an organic entry point and has none), or a
    // listing id in the first message. Everything else — the keyword and click-window guesses, web-form and
    // concierge leads (a phone nobody verified never decides the chat under it: owner rule
    // D9, 2026-09-29), legacy imports — goes to the owner's Unsure list. The GLOBs
    // are deliberately a little looser than LISTING_ID_RE in lib/inbox/eligibility.mjs (no
    // word boundary on either side) and were checked against the live data on 2026-09-28
    // (only the 2 Ref leads' snippets carry a listing id: 2 in, every other lead unsure). Each lead put `in` gets the floor an automatic join would have:
    // 24 h before it was created. `json_extract` raises on malformed JSON, and one bad touchpoint
    // must not stop bona-api starting, so it only runs in the last branch of a CASE, after
    // json_valid(...) and json_type(...) = 'text': SQLite evaluates a CASE lazily, but
    // promises no order for the two sides of an AND. Only a string snippet counts, since
    // json_extract returns an object or array as its JSON text, which a GLOB would match;
    // likewise only an object `ad_meta`, and only its string fields.
    // Team and never-list numbers are not excluded here; app.inboxMaintenance() moves them
    // out on start (P2-20).
    // `inbox_candidates` (added to v4 on 2026-09-28 in a later commit than the rest of v4,
    // before v4 ever shipped: no file anywhere is at v4 without it) is the owner's list of
    // real-estate chats to check (D17): a chat that used property words, in either
    // direction, but gave no sure sign it is about Bona. It is not a lead and holds no
    // message text: only who (number, jid, lid, the name WhatsApp shows for them), when
    // (first and last message, how many), which property words (`words`, comma-joined, at
    // most 8) and who wrote last. `dismissed` is the owner's "Not a client": the row stays,
    // emptied of everything but its ids, only so the chat is not listed again. One row per
    // number, jid and lid (UNIQUE; NULLs do not collide). No foreign keys, as in v3.
    // `chat_rev` (added to v4 on 2026-09-30, also before v4 shipped) is the chat's revision
    // for the reply form's stale-view guard (lib/inbox/store.mjs `revision`): lib/inbox/store.mjs
    // adds 1 in the same transaction as every new message, every staff or Dana send (and
    // again when it leaves pending), every new gap and every purge of the chat. It lives on
    // the lead row because that row is never deleted, so the number never goes down or
    // comes back after a purge; every existing lead starts at 0.
    // Migrations here only ever add.
    version: 4,
    sql: `
      ALTER TABLE leads ADD COLUMN inbox_state TEXT CHECK (inbox_state IN ('in','unsure','out'));
      ALTER TABLE leads ADD COLUMN inbox_since INTEGER;
      ALTER TABLE leads ADD COLUMN handler_user_id TEXT;
      ALTER TABLE leads ADD COLUMN last_msg_ts INTEGER;
      ALTER TABLE leads ADD COLUMN needs_human INTEGER NOT NULL DEFAULT 0 CHECK (needs_human IN (0,1));
      ALTER TABLE leads ADD COLUMN history_from INTEGER;
      ALTER TABLE leads ADD COLUMN chat_rev INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS leads_inbox ON leads(inbox_state, last_msg_ts);
      CREATE TABLE IF NOT EXISTS wa_messages (
        key_id TEXT NOT NULL PRIMARY KEY, lead_id TEXT NOT NULL, jid TEXT,
        direction TEXT NOT NULL CHECK (direction IN ('in','out')),
        sender_kind TEXT NOT NULL CHECK (sender_kind IN ('client','staff','dana','owner_number')),
        sender_user_id TEXT, text TEXT, media_type TEXT, ts INTEGER NOT NULL, status TEXT,
        CHECK ((direction = 'in') = (sender_kind = 'client'))
      );
      CREATE INDEX IF NOT EXISTS wa_messages_lead ON wa_messages(lead_id, ts);
      CREATE TABLE IF NOT EXISTS wa_outbox (
        send_id TEXT NOT NULL PRIMARY KEY, lead_id TEXT, jid TEXT NOT NULL, text TEXT, user_id TEXT,
        sender_kind TEXT NOT NULL CHECK (sender_kind IN ('staff','dana','code','note')),
        status TEXT NOT NULL CHECK (status IN ('pending','accepted','failed','uncertain')),
        key_id TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, error TEXT,
        CHECK (sender_kind <> 'code' OR text IS NULL)
      );
      CREATE INDEX IF NOT EXISTS wa_outbox_key ON wa_outbox(key_id);
      CREATE INDEX IF NOT EXISTS wa_outbox_lead ON wa_outbox(lead_id, created);
      CREATE INDEX IF NOT EXISTS wa_outbox_created ON wa_outbox(created);
      CREATE TABLE IF NOT EXISTS inbox_reads (user_id TEXT NOT NULL, lead_id TEXT NOT NULL, last_read_ts INTEGER NOT NULL, PRIMARY KEY (user_id, lead_id));
      CREATE TABLE IF NOT EXISTS wa_gaps (key_id TEXT NOT NULL PRIMARY KEY, lead_id TEXT, jid TEXT, ts INTEGER, reason TEXT);
      CREATE INDEX IF NOT EXISTS wa_gaps_lead ON wa_gaps(lead_id, ts);
      CREATE TABLE IF NOT EXISTS inbox_candidates (
        cand_id TEXT NOT NULL PRIMARY KEY, jid TEXT UNIQUE, lid TEXT UNIQUE, phone_e164 TEXT UNIQUE, name TEXT,
        first_ts INTEGER NOT NULL, last_ts INTEGER NOT NULL, hits INTEGER NOT NULL DEFAULT 1, words TEXT,
        last_dir TEXT CHECK (last_dir IN ('in','out')),
        state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','dismissed')), updated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS inbox_candidates_state ON inbox_candidates(state, last_ts);
      UPDATE leads SET
        inbox_state = CASE WHEN match_method = 'ref'
            OR (match_method = 'ad_meta' AND EXISTS (SELECT 1 FROM touchpoints t WHERE t.lead_id = leads.lead_id AND t.event_type = 'lead_created'
                       AND CASE WHEN json_valid(t.meta) IS NOT 1 THEN 0
                                WHEN json_type(t.meta, '$.ad_meta') IS NOT 'object' THEN 0
                                ELSE (json_type(t.meta, '$.ad_meta.ctwa_clid') IS 'text' AND trim(json_extract(t.meta, '$.ad_meta.ctwa_clid'), char(32, 9, 10, 11, 12, 13)) <> '')
                                  OR (json_type(t.meta, '$.ad_meta.conversion_source') IS 'text' AND trim(json_extract(t.meta, '$.ad_meta.conversion_source'), char(32, 9, 10, 11, 12, 13)) <> '')
                                  OR (json_type(t.meta, '$.ad_meta.entry_point_conversion_source') IS 'text'
                                      AND json_extract(t.meta, '$.ad_meta.entry_point_conversion_source') = 'ctwa_ad')
                                  OR (json_type(t.meta, '$.ad_meta.source_type') IS 'text'
                                      AND lower(trim(json_extract(t.meta, '$.ad_meta.source_type'), char(32, 9, 10, 11, 12, 13))) IN ('ad', 'ads')) END))
            OR EXISTS (SELECT 1 FROM touchpoints t WHERE t.lead_id = leads.lead_id AND t.event_type = 'lead_created'
                       AND CASE WHEN json_valid(t.meta) IS NOT 1 THEN 0
                                WHEN json_type(t.meta, '$.snippet') IS NOT 'text' THEN 0
                                ELSE upper(json_extract(t.meta, '$.snippet')) GLOB '*BONA-[0-9][0-9][0-9]*'
                                  OR upper(json_extract(t.meta, '$.snippet')) GLOB '*BONA-W[0-9][0-9][0-9]*' END)
          THEN 'in' ELSE 'unsure' END;
      UPDATE leads SET inbox_since = created, history_from = created - 86400000 WHERE inbox_state = 'in';
    `,
  },
  {
    // Phone alerts (2026-09-27 design §5, Phase 3). One row per browser push subscription
    // (its endpoint is UNIQUE: posting it again moves it to whoever posted it). It belongs
    // to a member AND to the login session that posted it (`session_hash` = that
    // `auth_sessions.token_hash`): a push goes only to a subscription whose session is still
    // there and is the same member's, so logging out on one device ends alerts on that
    // device only, and a session that expires takes its device's alerts with it until the
    // next signed-in page posts the subscription again (lib/alerts.mjs). `p256dh`/`auth` are
    // kept though a payload-less push never uses them. A NULL `session_hash` is a subscription
    // with no session: it is never pushed to, and the daily upkeep sweeps it. No message text,
    // name or number is ever stored here. Migrations here only ever add.
    version: 5,
    sql: `
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id TEXT NOT NULL PRIMARY KEY, user_id TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL, auth TEXT NOT NULL, session_hash TEXT,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, last_ok INTEGER, fail_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions(user_id);
      CREATE INDEX IF NOT EXISTS push_subscriptions_session ON push_subscriptions(session_hash);
    `,
  },
  {
    // Dana on WhatsApp (2026-09-27 design §6, Phase 4). Per chat: her kill switch (`dana_off`),
    // the owner's "answer here even while she is off everywhere" test flag (`dana_test`), the
    // Retell chat she keeps for this WhatsApp chat and when it was last used (renewed after
    // 23 h idle), whether her first message — the one that says who she is — has gone, and
    // when a human (a team member's reply, the owner's phone, Lisa) last wrote to the client:
    // she stays quiet for 24 h after that (D13). The backfill reads the newest human outbound
    // already stored for every `in` chat, so on the day she goes live she is quiet in every
    // chat a person answered in the last day. Migrations here only ever add.
    version: 6,
    sql: `
      ALTER TABLE leads ADD COLUMN dana_off INTEGER NOT NULL DEFAULT 0 CHECK (dana_off IN (0,1));
      ALTER TABLE leads ADD COLUMN dana_test INTEGER NOT NULL DEFAULT 0 CHECK (dana_test IN (0,1));
      ALTER TABLE leads ADD COLUMN dana_chat_id TEXT;
      ALTER TABLE leads ADD COLUMN dana_chat_ts INTEGER;
      ALTER TABLE leads ADD COLUMN dana_introduced INTEGER NOT NULL DEFAULT 0 CHECK (dana_introduced IN (0,1));
      ALTER TABLE leads ADD COLUMN last_human_out_ts INTEGER;
      UPDATE leads SET last_human_out_ts = (SELECT MAX(m.ts) FROM wa_messages m WHERE m.lead_id = leads.lead_id AND m.direction = 'out' AND m.sender_kind IN ('staff','owner_number'))
        WHERE inbox_state = 'in';
      -- The newest client message a Dana send answers, written with her row before the call
      -- (so a message that arrives while she composes is not counted as answered); NULL on
      -- every other row.
      ALTER TABLE wa_outbox ADD COLUMN covers_ts INTEGER;
    `,
  },
  {
    version: 7,
    sql: `
      CREATE TABLE enquiry_receipts (
        event_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL,
        lead_id TEXT NOT NULL REFERENCES leads(lead_id) ON DELETE CASCADE,
        created INTEGER NOT NULL,
        notify_status TEXT NOT NULL DEFAULT 'pending'
      );
      CREATE TABLE lead_tasks (
        task_id TEXT PRIMARY KEY, lead_id TEXT NOT NULL REFERENCES leads(lead_id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('handoff','followup','viewing')),
        source TEXT NOT NULL, reason TEXT, details TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL CHECK(status IN ('open','requested','confirmed','done','cancelled')),
        due_ts INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL,
        done_by TEXT, telegram_status TEXT NOT NULL DEFAULT 'disabled'
      );
      CREATE UNIQUE INDEX lead_tasks_open_handoff ON lead_tasks(lead_id)
        WHERE kind='handoff' AND status='open';
      CREATE INDEX lead_tasks_queue ON lead_tasks(status,due_ts,created);
    `,
  },
  {
    // The assistant for every client (the 2026-11-27 automation design, §11.1; it is kept
    // outside this repo). Additive only: no table is
    // rebuilt, so the wa_outbox CHECKs of v4 stay exactly as they are, and the v7 code still
    // opens a v8 file (migrate() skips every step at or below user_version), so a code
    // rollback still starts. Nothing reads or writes any of it until later releases.
    // - `leads.inbox_via` is how a chat joined the inbox beyond today's proof rules:
    //   'own_number' | 'owner_test', NULL = joined by proof (as today). Stamped at the join,
    //   never rewritten. No CHECK: the vocabulary grows (email), and SQLite cannot change one.
    // - `leads.dana_hold_until` (ms) and `dana_hold_reason` hold the assistant in one chat:
    //   cap_chat | loop | send_failed | booking_unconfirmed | brain_out (code vocabulary, no
    //   CHECK); a reason with no time holds until a person writes (or the dashboard button
    //   lets it answer again). `dana_off` stays the
    //   client's own stop only.
    // - `wa_outbox.media_kind`: a brochure goes out as a document but keeps sender_kind 'dana',
    //   so the caps, the ingest match and the poller's Dana check still count it (a new
    //   sender kind would need the CHECK rebuilt). NULL = text.
    // - `wa_outbox.guarded` is 1 only on the bubbles of a brain turn whose text passed the reply
    //   guard; the guard allows an earlier amount back only from such rows. Every older row
    //   (staff, codes, notes, Retell-era Dana sends) is 0.
    // - `owner_notes` is the ledger of WhatsApp notes to the owner: a row first (queued, one
    //   per dedupe_key, ever), the wa_outbox row (kind 'note', no lead, no text) only when it
    //   is sent. `meta` is JSON of codes only; a note is rendered at send time and its text is
    //   never stored. No foreign key: purging a lead deletes its rows.
    // - `viewing_bookings` is one calendar event per row. No foreign key on purpose: a booking
    //   outlives a lead purge so its event can still be cancelled. The two partial unique
    //   indexes allow one `booked` row per start time and per lead; done, cancelled and
    //   cancel-pending rows never block a new booking.
    // The text keys are NOT NULL because a rowid table's TEXT PRIMARY KEY otherwise takes NULL
    // (see v4), and client_told is 0 or 1 like every other flag here.
    // Migrations here only ever add.
    version: 8,
    sql: `
      ALTER TABLE leads ADD COLUMN inbox_via TEXT;
      ALTER TABLE leads ADD COLUMN dana_hold_until INTEGER;
      ALTER TABLE leads ADD COLUMN dana_hold_reason TEXT;
      ALTER TABLE wa_outbox ADD COLUMN media_kind TEXT CHECK (media_kind IS NULL OR media_kind IN ('document'));
      ALTER TABLE wa_outbox ADD COLUMN guarded INTEGER NOT NULL DEFAULT 0 CHECK (guarded IN (0,1));
      CREATE TABLE IF NOT EXISTS owner_notes (
        note_id TEXT NOT NULL PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('new_client','handover','booking','stopped','summary','command','alert','mail')),
        lead_id TEXT,
        dedupe_key TEXT NOT NULL UNIQUE,
        due_ts INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','uncertain','merged','dropped')),
        send_id TEXT,
        meta TEXT,
        created INTEGER NOT NULL, updated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS owner_notes_due ON owner_notes(status, due_ts);
      CREATE TABLE IF NOT EXISTS viewing_bookings (
        booking_id TEXT NOT NULL PRIMARY KEY,
        lead_id TEXT NOT NULL,
        task_id TEXT,
        listing_id TEXT NOT NULL,
        start_ts INTEGER NOT NULL, end_ts INTEGER NOT NULL,
        event_id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK (status IN ('booked','cancel_pending','cancelled','done')),
        client_told INTEGER NOT NULL DEFAULT 0 CHECK (client_told IN (0,1)),
        created INTEGER NOT NULL, updated INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS viewing_bookings_slot ON viewing_bookings(start_ts) WHERE status = 'booked';
      CREATE UNIQUE INDEX IF NOT EXISTS viewing_bookings_lead ON viewing_bookings(lead_id) WHERE status = 'booked';
    `,
  },
  {
    // Bona Reach (owner order 2026-12-11): one first WhatsApp message to an old TK lead whose need fits
    // Bona's stock, ten a day at most, one per person ever. PR 1 plans the daily list and sends the owner
    // a note of it; nothing sends yet. Additive only, like v8: the v8 code opens a v9 file (migrate()
    // skips every step at or below user_version), so a code rollback still starts.
    // - `wa_outbox.origin` marks the sends reach makes (PR 2), so the failure counters and the caps can
    //   tell them from the inbox's own sends (`origin IS NULL`). NULL = every send there was before.
    // - `reach_contacts` is one row per phone, ever (the PRIMARY KEY is the "one message per person"
    //   rule): planned for a day as item 1-10, then skipped/vetoed by the owner, expired at the day's
    //   end, or on to sending and its outcome. `need` is the model's JSON summary of the TK enquiry
    //   (lib/reach/need.mjs), `best_listing` the listing the matcher picked, `lid` the @lid WhatsApp
    //   answered for the number. `send_id` is the wa_outbox row of the one message.
    // - A row at sending or later, and a skipped or vetoed one, never goes back to planned: the trigger
    //   holds it here as well as in lib/reach/index.mjs, so no code path can write to a person twice.
    //   Only planned and expired rows may be planned (again).
    // - `reach_days` is one row per Riyadh day ('YYYY-MM-DD'): the list's state, the owner note that
    //   carried it (`note_id`, `noted_ts`), when it may be released (PR 2), and whether it was a dry run.
    // - `reach_needs` caches the need per TK phone and a hash of the enquiry it was read from, so an
    //   unchanged enquiry is never read by the model twice.
    // No foreign keys: a reach row must outlive a lead purge, or a purged person could be written to again.
    version: 9,
    sql: `
      ALTER TABLE wa_outbox ADD COLUMN origin TEXT CHECK (origin IS NULL OR origin IN ('reach'));
      CREATE TABLE IF NOT EXISTS reach_contacts (
        phone_e164 TEXT NOT NULL PRIMARY KEY,
        tk_id TEXT,
        lead_id TEXT,
        intent TEXT,
        language TEXT,
        first_name TEXT,
        need TEXT,
        best_listing TEXT,
        score INTEGER,
        last_inbound_ts INTEGER,
        tk_created_ts INTEGER,
        plan_day TEXT,
        item_no INTEGER,
        due_ts INTEGER,
        status TEXT NOT NULL CHECK (status IN ('planned','skipped','vetoed','expired','sending','sent','failed','uncertain','declined','opted_out')),
        send_id TEXT UNIQUE,
        variant INTEGER,
        lid TEXT,
        created INTEGER NOT NULL, updated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS reach_contacts_day ON reach_contacts(plan_day, item_no);
      CREATE TRIGGER IF NOT EXISTS reach_contacts_no_replan BEFORE UPDATE OF status ON reach_contacts
        WHEN NEW.status = 'planned' AND OLD.status NOT IN ('planned','expired')
        BEGIN SELECT RAISE(ABORT, 'reach: a contact past planning never goes back to planned'); END;
      CREATE TABLE IF NOT EXISTS reach_days (
        day TEXT NOT NULL PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('planned','noted','released','vetoed','done','cancelled')),
        note_id TEXT,
        noted_ts INTEGER,
        release_ts INTEGER,
        dry INTEGER NOT NULL DEFAULT 0 CHECK (dry IN (0,1)),
        created INTEGER NOT NULL, updated INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reach_needs (
        tk_key TEXT NOT NULL PRIMARY KEY,
        src_hash TEXT NOT NULL,
        need TEXT,
        created INTEGER NOT NULL
      );
    `,
  },
  {
    // The tap-to-sign-in link (2026-12-13 spec §2): one more way to finish the same challenge row.
    // - `link_hash` is sha256 of the link's token, which is written only in the WhatsApp message (never
    //   stored, logged or answered). NULL for a decoy and for every row from before the link; unique when set.
    // - `match_n` is the 2-digit number the code page shows and the approving phone must pick. Every
    //   challenge has one, decoys too, so the code page looks the same for anyone.
    // - `approved_at` is set when another device picked the right number; the browser holding the try nonce
    //   then collects the session. The row's one `used` flag still ends it, whichever way finishes first.
    // All nullable: the v9 code's own insert names none of them, so a code rollback still starts and signs in.
    version: 10,
    sql: `
      ALTER TABLE auth_challenges ADD COLUMN link_hash TEXT;
      ALTER TABLE auth_challenges ADD COLUMN match_n INTEGER;
      ALTER TABLE auth_challenges ADD COLUMN approved_at INTEGER;
      CREATE UNIQUE INDEX IF NOT EXISTS auth_challenges_link ON auth_challenges(link_hash) WHERE link_hash IS NOT NULL;
    `,
  },
  {
    // Passkeys, "Face ID / fingerprint" (2026-12-13 spec §3.1). Nothing here is a secret: a row is a credential's id
    // (base64url), whose public key (SPKI DER, base64) it is, its algorithm (ES256 or RS256) and its signature counter.
    // Still never logged or audited (lib/dashboard/passkeys.mjs).
    // - `users.webauthn_id` is the WebAuthn user handle: 16 random bytes (base64url) made at a person's first passkey,
    //   never their phone or user id. Unique when set.
    // - A member's passkeys go when they are deactivated (lib/team.mjs), in the same transaction as their sessions.
    // All additive and nullable: the v10 code names none of them, so a code rollback still starts and signs in.
    version: 11,
    sql: `
      CREATE TABLE IF NOT EXISTS passkeys (
        cred_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        public_key TEXT NOT NULL,
        alg INTEGER NOT NULL CHECK (alg IN (-7, -257)),
        sign_count INTEGER NOT NULL DEFAULT 0 CHECK (sign_count >= 0),
        created INTEGER NOT NULL,
        last_used INTEGER,
        label TEXT
      );
      CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys(user_id);
      ALTER TABLE users ADD COLUMN webauthn_id TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS users_webauthn ON users(webauthn_id) WHERE webauthn_id IS NOT NULL;
    `,
  },
  {
    // The Calls page (docs/superpowers/plans/2026-12-13-bona-calls-page.md): one row per call, the phone line's
    // (uploaded by the PC, schema bona-call-record/1) and the website's (lib/webcall.mjs). Personal data: the
    // caller's number (digits, as leads.phone_e164; null when hidden or a website call), what was said and saved.
    // A recording is a file in <BONA_DATA>/call-audio/ (lib/calls.mjs), never in this table. No foreign key on
    // lead_id: a call outlives a lead purge, and the owner's delete takes its rows by itself. `calls_deleted` holds the
    // ids (no person in them) of calls the owner deleted, for two years (AUDIO_KEEP_MS), so a late upload or a backfill never brings one back.
    // New tables only: the v11 code never names them, so a code rollback still starts.
    version: 12,
    sql: `
      CREATE TABLE IF NOT EXISTS calls (
        call_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('phone', 'web')),
        started INTEGER NOT NULL,
        ended INTEGER,
        seconds INTEGER NOT NULL DEFAULT 0,
        caller_e164 TEXT,
        end_reason TEXT,
        missed INTEGER NOT NULL DEFAULT 0,
        language TEXT,
        lead_id TEXT,
        summary TEXT,
        turns TEXT,
        details TEXT,
        listings TEXT,
        page TEXT,
        audio_status TEXT,
        audio_file TEXT,
        audio_bytes INTEGER,
        audio_sha256 TEXT,
        audio_at INTEGER,
        received INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS calls_started ON calls(started);
      CREATE INDEX IF NOT EXISTS calls_caller ON calls(caller_e164) WHERE caller_e164 IS NOT NULL;
      CREATE INDEX IF NOT EXISTS calls_lead ON calls(lead_id) WHERE lead_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS calls_deleted (call_id TEXT PRIMARY KEY, ts INTEGER NOT NULL);
    `,
  },
  {
    // Easy staff sign-in (2026-12-13 easy-staff-sign-in design §4-§9). Nothing here signs anyone in on its own:
    // - `auth_sessions` gains a public id (`sid`, 12 random bytes in hex: My devices names a session by it, never by
    //   its token's hash), how it was signed in (`method`: code, link, qr, passkey, google, zoho, microsoft), the
    //   device (`device_hash` = sha256 of the `bona_dev` cookie, `device_label` = "Chrome on Windows") and when it was
    //   last used. Every session from before gets a `sid` here; the rest stays NULL ("unknown").
    // - `signin_emails`: up to three sign-in emails the owner typed per person (§4.2, lower-case).
    // - `linked_identities`: a Google / Zoho / Microsoft account (provider, iss, sub) linked to one person, with the
    //   email it showed when it was linked (My devices shows it).
    // - `oauth_states`: one row per "Continue with …" in flight: sha256(state), the nonce and PKCE verifier, the mode,
    //   the person for a link, the return path; 10 minutes, one use.
    // - `known_devices`: the devices a person has signed in on (§7), so a new one can be told to their WhatsApp.
    // - `qr_logins`: a PC's QR sign-in (§5): sha256(token) and sha256(poll secret), 2 minutes, one use.
    // - `signin_alerts`: the "Not you? Tap to sign it out" links (§7): sha256(token), 7 days, one use.
    // - `signin_events`: the owner's sign-in history (§9): time, person (or none), how, result, device label. Kept
    //   90 days (lib/dashboard/signin-log.mjs). No phone number, code, email or address.
    // All additive (new tables, nullable columns): the v12 code names none of them, so a code rollback still starts and
    // signs in. A person turned off loses their identities, devices and open tokens (lib/team.mjs deactivateUser).
    version: 13,
    sql: `
      ALTER TABLE auth_sessions ADD COLUMN sid TEXT;
      ALTER TABLE auth_sessions ADD COLUMN method TEXT;
      ALTER TABLE auth_sessions ADD COLUMN device_hash TEXT;
      ALTER TABLE auth_sessions ADD COLUMN device_label TEXT;
      ALTER TABLE auth_sessions ADD COLUMN last_used INTEGER;
      UPDATE auth_sessions SET sid = lower(hex(randomblob(12))) WHERE sid IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS auth_sessions_sid ON auth_sessions(sid) WHERE sid IS NOT NULL;
      CREATE TABLE IF NOT EXISTS signin_emails (
        user_id TEXT NOT NULL, email TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (user_id, email)
      );
      CREATE INDEX IF NOT EXISTS signin_emails_email ON signin_emails(email);
      CREATE TABLE IF NOT EXISTS linked_identities (
        provider TEXT NOT NULL CHECK (provider IN ('google','zoho','microsoft')), iss TEXT NOT NULL, sub TEXT NOT NULL,
        user_id TEXT NOT NULL, email TEXT, created INTEGER NOT NULL, last_used INTEGER, PRIMARY KEY (provider, iss, sub)
      );
      CREATE INDEX IF NOT EXISTS linked_identities_user ON linked_identities(user_id);
      CREATE TABLE IF NOT EXISTS oauth_states (
        state_hash TEXT PRIMARY KEY, provider TEXT NOT NULL CHECK (provider IN ('google','zoho','microsoft')),
        mode TEXT NOT NULL CHECK (mode IN ('signin','link')), user_id TEXT, nonce TEXT NOT NULL, verifier TEXT NOT NULL,
        return_path TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0,1))
      );
      CREATE INDEX IF NOT EXISTS oauth_states_expires ON oauth_states(expires);
      CREATE TABLE IF NOT EXISTS known_devices (
        user_id TEXT NOT NULL, device_hash TEXT NOT NULL, label TEXT, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
        PRIMARY KEY (user_id, device_hash)
      );
      CREATE TABLE IF NOT EXISTS qr_logins (
        token_hash TEXT PRIMARY KEY, poll_hash TEXT NOT NULL UNIQUE, label TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('waiting','approved','denied','used')), approver_id TEXT, decided INTEGER
      );
      CREATE INDEX IF NOT EXISTS qr_logins_expires ON qr_logins(expires);
      CREATE TABLE IF NOT EXISTS signin_alerts (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_hash TEXT, label TEXT, created INTEGER NOT NULL,
        expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0,1)), all_until INTEGER, device_hash TEXT
      );
      CREATE INDEX IF NOT EXISTS signin_alerts_user ON signin_alerts(user_id);
      CREATE TABLE IF NOT EXISTS signin_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, user_id TEXT, method TEXT NOT NULL,
        result TEXT NOT NULL CHECK (result IN ('ok','wrong_code','not_on_team','expired','refused','alert_signout')), device_label TEXT
      );
      CREATE INDEX IF NOT EXISTS signin_events_ts ON signin_events(ts);
      CREATE INDEX IF NOT EXISTS signin_events_user ON signin_events(user_id, ts);
    `,
  },
  {
    // The owner's Claude app (2026-12-16 MCP spec §2-§3). Read: the `ai_*` views, the only thing the bridge on this host
    // reads (bona.db opened read-only). They show what the owner decided Claude may see (16 Dec 2026): names, full phones,
    // notes, WhatsApp text, call transcripts. They never show an id or deed number, a password, a token, a secret, a code,
    // a passkey or push key, a tracking id (ip, ua, fbp, fbc, click ids, a visitor's session and anon ids, the touch
    // bundles that carry them, a touchpoint's raw meta), a WhatsApp jid or lid, a recording's file, or who on the team moved
    // a stage; and they read no sign-in, session, device or push table (test/ai-views.test.mjs checks names and values).
    // Calls the owner deleted are left out; a purged chat's messages are gone from wa_messages already. Times stay in ms
    // as stored, with ISO 8601 UTC text beside the main ones (`*_at`). `ai_leads.waiting` and `wait_since` are the
    // dashboard's queue (WAITING_WHERE: no first reply and not won or lost), timed from the first inbound message, else
    // from creation. `ai_viewings` lists the calendar bookings (one counts only with its task: status 'booked' without a
    // task is a hold) and the viewing tasks that have no booking. `ai_switches` lists every switch (only an exact '1' is
    // on, as team.isOn reads it) and what kind of writer changed it last, never a user id.
    // Write: `mcp_action_log`, one row per action request (lib/mcp-action.mjs): its request_id (UNIQUE: dedupe), the
    // action, the actor (`claude:owner`), the lead, the outcome (ok NULL while it runs), the answer's result and the call's
    // digest (sha256 of action, args and actor: a request_id replays only for the same call); the
    // message.send rows are the day's cap. Never a note's or a message's text.
    // Views and a new table only: the v13 code opens a v14 file (migrate() skips every step at or below user_version).
    // A LATER MIGRATION that drops, renames or rebuilds a column or table an ai_ view reads must DROP those views first
    // and CREATE them again in the same step: SQLite refuses the change while a view names it ("error in view ...").
    // Chat words (a touchpoint's first-message snippet, WhatsApp text) are not shown for a chat the owner threw out
    // (aiChatHidden: Not a client, a never-list or colleague number), and no snippet older than the 5-year retention.
    version: 14,
    sql: `
      CREATE TABLE IF NOT EXISTS mcp_action_log (
        id TEXT NOT NULL PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, action TEXT NOT NULL, actor TEXT NOT NULL, lead_id TEXT,
        ok INTEGER CHECK (ok IS NULL OR ok IN (0,1)), error TEXT, result_json TEXT, created INTEGER NOT NULL, call_digest TEXT
      );
      CREATE INDEX IF NOT EXISTS mcp_action_log_day ON mcp_action_log(action, created);

      CREATE VIEW IF NOT EXISTS ai_leads AS${aiLeadsView(AI_WAITING)};

      CREATE VIEW IF NOT EXISTS ai_touchpoints AS
        SELECT t.id, t.lead_id, t.ts, ${isoOf('t.ts')} AS ts_at, t.channel, t.event_type, t.source, t.medium, t.campaign, t.campaign_id,
          t.listing_id, ${jsonText('t.meta', 'note')} AS note,
          CASE WHEN ${aiChatHidden('t.lead_id')} OR t.ts < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - ${AI_RETENTION_MS} THEN NULL
            ELSE ${jsonText('t.meta', 'snippet')} END AS snippet
        FROM touchpoints t;

      CREATE VIEW IF NOT EXISTS ai_stage_history AS
        SELECT h.id, h.lead_id, h.stage, h.ts, ${isoOf('h.ts')} AS ts_at, h.note FROM lead_stage_history h;

      CREATE VIEW IF NOT EXISTS ai_tasks AS
        SELECT t.task_id, t.lead_id, t.kind, t.source, t.reason, t.status, t.due_ts, ${isoOf('t.due_ts')} AS due_at,
          ${jsonText('t.details', 'note')} AS note, CASE WHEN json_valid(t.details) THEN t.details END AS details,
          t.telegram_status, t.created, ${isoOf('t.created')} AS created_at, t.updated
        FROM lead_tasks t;

      CREATE VIEW IF NOT EXISTS ai_viewings AS
        SELECT 'calendar' AS kind, v.booking_id AS viewing_id, v.lead_id, v.task_id, v.listing_id,
          v.start_ts, ${isoOf('v.start_ts')} AS start_at, v.end_ts, ${isoOf('v.end_ts')} AS end_at,
          CASE WHEN v.status = 'booked' AND v.task_id IS NULL THEN 'hold' ELSE v.status END AS status,
          CASE WHEN v.status = 'booked' AND v.task_id IS NOT NULL THEN 1 ELSE 0 END AS active,
          v.client_told, NULL AS note, v.created, v.updated
        FROM viewing_bookings v
        UNION ALL
        SELECT 'task', t.task_id, t.lead_id, t.task_id, ${jsonText('t.details', 'listing_id')},
          t.due_ts, ${isoOf('t.due_ts')}, NULL, NULL, t.status,
          CASE WHEN t.status IN ('requested','confirmed') THEN 1 ELSE 0 END,
          NULL, ${jsonText('t.details', 'note')}, t.created, t.updated
        FROM lead_tasks t
        WHERE t.kind = 'viewing' AND (CASE WHEN json_valid(t.details) THEN json_type(t.details, '$.booking_id') IS NULL ELSE 1 END);

      CREATE VIEW IF NOT EXISTS ai_wa_messages AS
        SELECT m.key_id AS message_id, m.lead_id, m.direction, m.sender_kind, m.sender_user_id,
          (SELECT u.name FROM users u WHERE u.user_id = m.sender_user_id) AS sender_name,
          m.text, m.media_type, m.ts, ${isoOf('m.ts')} AS ts_at, m.status
        FROM wa_messages m
        WHERE NOT ${aiChatHidden('m.lead_id')};

      CREATE VIEW IF NOT EXISTS ai_calls AS
        SELECT c.call_id, c.kind, c.started, ${isoOf('c.started')} AS started_at, c.ended, c.seconds, c.caller_e164, c.end_reason, c.missed,
          c.language, c.lead_id, c.summary, c.turns, c.details, c.listings,
          CASE WHEN instr(c.page, '?') > 0 THEN substr(c.page, 1, instr(c.page, '?') - 1) ELSE c.page END AS page,
          c.audio_status, c.received
        FROM calls c
        WHERE NOT EXISTS (SELECT 1 FROM calls_deleted d WHERE d.call_id = c.call_id);

      CREATE VIEW IF NOT EXISTS ai_ad_spend AS
        SELECT a.day, a.platform, a.campaign_id, a.campaign_name, a.spend_sar, a.clicks, a.impressions, a.source_spend, a.source_currency, a.imported_at
        FROM ad_spend a;

      CREATE VIEW IF NOT EXISTS ai_events_daily AS
        SELECT date(e.ts / 1000, 'unixepoch', '+3 hours') AS day, e.name, e.listing_id, COUNT(*) AS events,
          COUNT(DISTINCT e.session_id) AS sessions, COUNT(DISTINCT e.lead_id) AS leads
        FROM events e
        GROUP BY 1, e.name, e.listing_id;

      CREATE VIEW IF NOT EXISTS ai_reach AS
        SELECT d.day, d.status AS day_status, d.dry, d.noted_ts, d.release_ts,
          (SELECT COUNT(*) FROM reach_contacts c WHERE c.plan_day = d.day) AS contacts,
          ${['planned', 'skipped', 'vetoed', 'expired', 'sending', 'sent', 'failed', 'uncertain', 'declined', 'opted_out'].map(reachCount).join(', ')}
        FROM reach_days d;

      CREATE VIEW IF NOT EXISTS ai_switches AS${aiSwitchesView(AI_SWITCH_DEFAULTS)};

      CREATE VIEW IF NOT EXISTS ai_owner_notes AS
        SELECT n.note_id, n.kind, n.lead_id, n.due_ts, ${isoOf('n.due_ts')} AS due_at, n.status,
          CASE WHEN json_valid(n.meta) THEN n.meta END AS meta_codes, n.created, n.updated
        FROM owner_notes n;

      CREATE VIEW IF NOT EXISTS ai_team AS
        SELECT u.user_id, u.name, u.role, u.active, u.created, u.last_login FROM users u;

      CREATE VIEW IF NOT EXISTS ai_mcp_actions AS
        SELECT a.id, a.request_id, a.action, a.actor, a.lead_id, a.ok, a.error, a.created, ${isoOf('a.created')} AS created_at
        FROM mcp_action_log a;
    `,
  },
  {
    version: 15,
    // The Call button (2026-12-18 design, docs/superpowers/specs/2026-12-18-bona-call-button-design.md §4.5).
    // `calls.direction`: 'inbound' (every call so far, and every call the PC sends without the key) or 'outbound' (a
    // call the owner placed from the dashboard); the CHECK keeps any other word out. `ai_calls` lists its columns by
    // name and is left as it is. `ai_switches` names every switch, so the new one (`phone_dial`, off by default) needs
    // the view again: dropped and created in this one step. Additive: the v14 code opens a v15 file (migrate() skips
    // every step at or below user_version; its inserts leave the column to its default) and the view only gains a row.
    sql: `
      ALTER TABLE calls ADD COLUMN direction TEXT NOT NULL DEFAULT 'inbound' CHECK (direction IN ('inbound', 'outbound'));
      DROP VIEW IF EXISTS ai_switches;
      CREATE VIEW ai_switches AS${aiSwitchesView(AI_SWITCH_DEFAULTS_V15)};
    `,
  },
  {
    version: 16,
    // Files, voice notes and the property picker in the team inbox (2026-12-21 design-bona.md §2.2). Add-only: the v15 code opens a
    // v16 file (migrate() skips every step at or below user_version; it never names the new column or tables).
    // - `wa_outbox.attach_id` links a staff send to its stored file. (`staff_media` marks a team member's file by its kind, so text reconciliation never settles it by a caption; `media_kind` cannot carry either: its CHECK allows only 'document'
    //   and SQLite cannot widen a CHECK, and the bot's PDF caps must not count staff files.)
    // - `chat_files` is one stored file a team member sent into a chat: the bytes live under $BONA_DATA/chat-files (0600), `rel_path` is
    //   relative to it. No foreign key: a purge deletes the rows (lib/chat-files.mjs), the daily upkeep deletes the bytes.
    // - `chat_property_files` is the ledger of which property PDF or link went to which chat, by whom (the bot's once-per-property rule).
    // - `ai_switches` names every switch, so it is dropped and created again with the three new ones (inbox_attach, inbox_picker,
    //   bot_brochure_ask; all off). Neither new table is read by any ai_ view.
    sql: `
      ALTER TABLE wa_outbox ADD COLUMN attach_id TEXT;
      ALTER TABLE wa_outbox ADD COLUMN staff_media TEXT CHECK (staff_media IS NULL OR staff_media IN ('image','video','document','voice'));
      CREATE TABLE IF NOT EXISTS chat_files (
        file_id TEXT NOT NULL PRIMARY KEY, lead_id TEXT NOT NULL, user_id TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('image','video','document','voice')),
        mime TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, rel_path TEXT NOT NULL, sha256 TEXT,
        meta TEXT, created INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chat_files_lead ON chat_files(lead_id, created);
      CREATE TABLE IF NOT EXISTS chat_property_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id TEXT NOT NULL, listing_id TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('pdf','link')), origin TEXT NOT NULL CHECK (origin IN ('bot','human','mcp')),
        actor TEXT, source TEXT, status TEXT NOT NULL CHECK (status IN ('accepted','uncertain')), send_id TEXT, created INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chat_property_files_lead ON chat_property_files(lead_id, listing_id);
      DROP VIEW IF EXISTS ai_switches;
      CREATE VIEW ai_switches AS${aiSwitchesView(AI_SWITCH_DEFAULTS_V16)};
    `,
  },
  {
    version: 17,
    // The waiting queue leaves out a chat the owner threw out (audit bona.u09.data.1, 22 Dec 2026). *Not a client* (and every
    // other `leaveInbox`: a never-list or colleague number, the owner's test switched off) sets `inbox_state` 'out' and leaves
    // the stage and `first_reply_ts` as they were, so such a chat stayed "waiting" for ever: at the top of the owner's
    // oldest-first list, in its count and in `ai_leads.waiting`. WAITING_WHERE (below) has the new test; `ai_leads.waiting`,
    // `wait_since` and `wait_since_at` follow it (AI_WAITING_V17), so the view is dropped and created again in this one step,
    // with the same columns in the same order. A view only: no row is written, no table changes, and the v16 code opens a
    // v17 file (migrate() skips every step at or below user_version). No other ai_ view reads `ai_leads`.
    sql: `
      DROP VIEW IF EXISTS ai_leads;
      CREATE VIEW ai_leads AS${aiLeadsView(AI_WAITING_V17)};
    `,
  },
  {
    version: 18,
    // The daily prune of done fan-out rows (lib/events.mjs pruneOld, audit bona.u09.ops.1, 22 Dec 2026) finds them by
    // status and age; `fanout_due` is (status, next_at), so `ts` had no index. events(ts), sessions(last_seen) and
    // audit_log(ts) have theirs since v1 and v3. One index only: no row is written, and the v17 code opens a v18 file
    // (migrate() skips every step at or below user_version).
    sql: `
      CREATE INDEX IF NOT EXISTS fanout_done ON fanout(status, ts);
    `,
  },
];

/** Columns of each table, in order — the single source for the insert/update helpers. */
const COLUMNS = {
  sessions: ['session_id', 'anon_id', 'ref', 'started', 'last_seen', 'pages', 'locale', 'first_touch', 'last_touch', 'fbp', 'fbc',
    'ga_client_id', 'ga_session_id', 'scid', 'ttp', 'ip', 'ua', 'country', 'consent_analytics', 'consent_ads'],
  events: ['event_id', 'ts', 'name', 'anon_id', 'session_id', 'lead_id', 'listing_id', 'path', 'props', 'src_first', 'src_last', 'ip', 'ua', 'country'],
  leads: ['lead_id', 'created', 'updated', 'phone_e164', 'wa_jid', 'wa_lid', 'name', 'channel', 'source', 'medium', 'campaign', 'campaign_id',
    'content', 'click_ids', 'ref', 'match_method', 'session_id', 'anon_id', 'listing_id', 'first_touch', 'last_touch', 'interest', 'budget',
    'timeline', 'district', 'language', 'notes', 'stage', 'stage_ts', 'value_sar', 'first_inbound_ts', 'first_reply_ts', 'legacy_id',
    'consent_ads', 'consent_analytics', 'inbox_state', 'inbox_since', 'handler_user_id', 'last_msg_ts', 'needs_human', 'history_from',
    'chat_rev', 'dana_off', 'dana_test', 'dana_chat_id', 'dana_chat_ts', 'dana_introduced', 'last_human_out_ts',
    'inbox_via', 'dana_hold_until', 'dana_hold_reason'],
  touchpoints: ['id', 'lead_id', 'ts', 'channel', 'event_type', 'source', 'medium', 'campaign', 'campaign_id', 'listing_id', 'meta'],
};

/** JSON columns per table: stringified on the way in, parsed on the way out. */
const JSON_COLUMNS = {
  sessions: ['first_touch', 'last_touch'],
  events: ['props', 'src_first', 'src_last'],
  leads: ['click_ids', 'first_touch', 'last_touch'],
  touchpoints: ['meta'],
};

/* ------------------------------------------------------------------ */
/* Value plumbing                                                      */
/* ------------------------------------------------------------------ */

const toJson = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
const fromJson = (v) => { if (v === null || v === undefined) return null; try { return JSON.parse(v); } catch { return null; } };
const toInt = (v) => (v === undefined || v === null ? null : (typeof v === 'boolean' ? (v ? 1 : 0) : Number(v)));

/** A bindable value: strings/numbers pass, booleans become 0/1, undefined becomes null. */
function bind(table, col, v) {
  if (JSON_COLUMNS[table]?.includes(col)) return toJson(v);
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'object' && v !== null) return JSON.stringify(v);
  return v;
}

function unwrap(table, row) {
  if (!row) return null;
  const out = { ...row };
  for (const col of JSON_COLUMNS[table] ?? []) if (col in out) out[col] = fromJson(out[col]);
  return out;
}

/* ------------------------------------------------------------------ */
/* Open                                                                */
/* ------------------------------------------------------------------ */

/**
 * Open (creating if needed) and migrate the store.
 * @param {string} file  path, or `':memory:'`
 * @returns the helpers below plus `db` (the DatabaseSync), `file`, `dataDir` and `close()`
 */
export function openDb(file = ':memory:') {
  const inMemory = file === ':memory:';
  if (!inMemory) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
    if (!fs.existsSync(file)) fs.closeSync(fs.openSync(file, 'a', 0o600));
    try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('PRAGMA foreign_keys=ON');
  db.exec('PRAGMA busy_timeout=3000');
  // The search of a client: a number in any form, an Arabic letter in either spelling. LIKE can do neither (leadFilter).
  db.function('bona_match', { deterministic: true }, (q, name, phone, notes, district, interest, listing, lead) => (matchesPerson(q, [name, notes, district, interest], phone, [listing, lead]) ? 1 : 0));
  // A failed migration is rolled back inside migrate(); the handle must not outlive it.
  try { migrate(db); } catch (err) { try { db.close(); } catch { /* already unusable */ } throw err; }

  const stmts = new Map();
  /** Prepared-statement cache: the same SQL text is compiled once per open. */
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) { s = db.prepare(sql); stmts.set(sql, s); }
    return s;
  };

  let txDepth = 0;
  /** Run `fn` inside a transaction. Re-entrant: an inner call joins the outer one. */
  function transaction(fn, { immediate = false } = {}) {
    if (txDepth > 0) return fn();
    db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
    txDepth += 1;
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw err;
    } finally {
      txDepth -= 1;
    }
  }

  function insertRow(table, row, { orIgnore = false } = {}) {
    const cols = COLUMNS[table].filter((c) => row[c] !== undefined);
    const sql = `INSERT ${orIgnore ? 'OR IGNORE ' : ''}INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
    return prep(sql).run(...cols.map((c) => bind(table, c, row[c])));
  }

  /* -------------------- sessions -------------------- */

  /**
   * Insert or update a session. First touch and `started` are kept from the first
   * call; `last_touch`, `last_seen`, consent and any id that is present are updated;
   * `pages` counts up by `s.pages ?? 0`. A `ref` that another session already holds is
   * not taken over — this session simply has none (`INSERT OR IGNORE` semantics on a
   * UNIQUE column, without losing the row).
   */
  function upsertSession(s) {
    if (!s?.session_id) throw new TypeError('session_id is required');
    return transaction(() => {
      let ref = s.ref ? String(s.ref).toUpperCase() : null;
      if (ref) {
        const owner = prep('SELECT session_id FROM sessions WHERE ref = ?').get(ref);
        if (owner && owner.session_id !== s.session_id) ref = null;
      }
      const existing = prep('SELECT session_id, ref FROM sessions WHERE session_id = ?').get(s.session_id);
      if (!existing) {
        insertRow('sessions', { ...s, ref, pages: toInt(s.pages ?? 0), consent_analytics: toInt(s.consent_analytics ?? 0), consent_ads: toInt(s.consent_ads ?? 0) });
        return { created: true };
      }
      const sets = ['last_seen = COALESCE(?, last_seen)', 'pages = pages + ?', 'first_touch = COALESCE(first_touch, ?)', 'last_touch = COALESCE(?, last_touch)', 'started = COALESCE(started, ?)'];
      const vals = [toInt(s.last_seen), toInt(s.pages ?? 0), toJson(s.first_touch), toJson(s.last_touch), toInt(s.started)];
      for (const col of ['anon_id', 'locale', 'fbp', 'fbc', 'ga_client_id', 'ga_session_id', 'scid', 'ttp', 'ip', 'ua', 'country']) {
        if (s[col] !== undefined && s[col] !== null && s[col] !== '') { sets.push(`${col} = ?`); vals.push(String(s[col])); }
      }
      for (const col of ['consent_analytics', 'consent_ads']) {
        if (s[col] !== undefined && s[col] !== null) { sets.push(`${col} = ?`); vals.push(toInt(s[col])); }
      }
      if (ref && !existing.ref) { sets.push('ref = ?'); vals.push(ref); }
      vals.push(s.session_id);
      prep(`UPDATE sessions SET ${sets.join(', ')} WHERE session_id = ?`).run(...vals);
      return { created: false };
    });
  }

  const getSession = (id) => unwrap('sessions', prep('SELECT * FROM sessions WHERE session_id = ?').get(String(id ?? '')));
  const getSessionByRef = (code) => unwrap('sessions', prep('SELECT * FROM sessions WHERE ref = ?').get(String(code ?? '').toUpperCase()));

  /* -------------------- events -------------------- */

  /** @returns {boolean} true when the row was new; a duplicate `event_id` is ignored */
  function insertEvent(e) {
    if (!e?.event_id) throw new TypeError('event_id is required');
    return insertRow('events', e, { orIgnore: true }).changes === 1;
  }

  const getEvent = (id) => unwrap('events', prep('SELECT * FROM events WHERE event_id = ?').get(String(id ?? '')));

  function eventsForSession(sessionId, { limit = 500 } = {}) {
    return prep('SELECT * FROM events WHERE session_id = ? ORDER BY ts ASC, rowid ASC LIMIT ?').all(String(sessionId ?? ''), limit).map((r) => unwrap('events', r));
  }

  /** Newest first. `name` may be a string or an array of names. */
  function recentEvents({ name = null, sinceTs = 0, untilTs = Number.MAX_SAFE_INTEGER, limit = 200 } = {}) {
    const names = name == null ? null : (Array.isArray(name) ? name : [name]);
    const where = ['ts >= ?', 'ts <= ?'];
    const vals = [toInt(sinceTs), toInt(untilTs)];
    if (names?.length) { where.push(`name IN (${names.map(() => '?').join(',')})`); vals.push(...names); }
    vals.push(limit);
    return prep(`SELECT * FROM events WHERE ${where.join(' AND ')} ORDER BY ts DESC, rowid DESC LIMIT ?`).all(...vals).map((r) => unwrap('events', r));
  }

  function setEventLead(eventId, leadId) {
    return prep('UPDATE events SET lead_id = ? WHERE event_id = ?').run(leadId, eventId).changes === 1;
  }

  /* -------------------- leads -------------------- */

  function insertLead(l) {
    if (!l?.lead_id) throw new TypeError('lead_id is required');
    insertRow('leads', l);
    return getLead(l.lead_id);
  }

  const getLead = (id) => unwrap('leads', prep('SELECT * FROM leads WHERE lead_id = ?').get(String(id ?? '')));
  const getLeadByPhone = (phone) => (phone ? unwrap('leads', prep('SELECT * FROM leads WHERE phone_e164 = ?').get(String(phone))) : null);
  const getLeadByJid = (jid) => (jid ? unwrap('leads', prep('SELECT * FROM leads WHERE wa_jid = ? OR wa_lid = ? ORDER BY created ASC LIMIT 1').get(String(jid), String(jid))) : null);
  const getLeadByLegacyId = (id) => (id ? unwrap('leads', prep('SELECT * FROM leads WHERE legacy_id = ?').get(String(id))) : null);

  /** Patch known columns only; unknown keys are dropped, `lead_id` cannot change. */
  function updateLead(leadId, patch = {}) {
    const cols = COLUMNS.leads.filter((c) => c !== 'lead_id' && patch[c] !== undefined);
    if (!cols.length) return false;
    const sql = `UPDATE leads SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE lead_id = ?`;
    return prep(sql).run(...cols.map((c) => bind('leads', c, patch[c])), String(leadId)).changes === 1;
  }

  /**
   * `inboxState` keeps only leads in that inbox state (the dashboard asks for `'in'` on a
   * staff member's behalf: staff see only the Bona inbox's leads).
   */
  /** The WHERE parts of listLeads' filter, shared with the counts so a count matches its list. */
  function leadFilter({ stage = null, q = null, inboxState = null, listingId = null, withHome = false } = {}) {
    const where = [];
    const vals = [];
    if (listingId) { where.push('listing_id = ?'); vals.push(String(listingId)); }
    if (withHome) where.push('listing_id IS NOT NULL');
    if (stage) { where.push('stage = ?'); vals.push(String(stage)); }
    if (inboxState) { where.push('inbox_state = ?'); vals.push(String(inboxState)); }
    if (q && String(q).trim()) {
      where.push('bona_match(?, name, phone_e164, notes, district, interest, listing_id, lead_id) = 1');
      vals.push(String(q));
    }
    return { where, vals };
  }

  /** Newest first; `active`: who moved or wrote last first (the new look's board). `listingId`: who asks about that home; `withHome`: about any. */
  function listLeads({ stage = null, q = null, limit = 100, offset = 0, inboxState = null, active = false, listingId = null, withHome = false } = {}) {
    const { where, vals } = leadFilter({ stage, q, inboxState, listingId, withHome });
    vals.push(Math.max(1, Math.min(1000, Number(limit) || 100)), Math.max(0, Number(offset) || 0));
    const order = active ? 'MAX(COALESCE(stage_ts, 0), COALESCE(last_msg_ts, 0), COALESCE(created, 0))' : 'created';
    const sql = `SELECT * FROM leads ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} DESC, rowid DESC LIMIT ? OFFSET ?`;
    return prep(sql).all(...vals).map((r) => unwrap('leads', r));
  }

  /** COUNT(*) of the leads listLeads would list with the same filter (any number of pages). */
  function countLeads({ stage = null, q = null, inboxState = null } = {}) {
    if (!q && !inboxState) {
      return stage
        ? prep('SELECT COUNT(*) AS n FROM leads WHERE stage = ?').get(String(stage)).n
        : prep('SELECT COUNT(*) AS n FROM leads').get().n;
    }
    // A search of only spaces filters nothing (leadFilter drops it): no bare WHERE then (review r1, Codex C1).
    const { where, vals } = leadFilter({ stage, q, inboxState });
    return prep(`SELECT COUNT(*) AS n FROM leads${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`).get(...vals).n;
  }

  /**
   * Leads that are owed a first reply, oldest first — the queue the owner works from.
   *
   * `stage IS NULL OR stage NOT IN (...)` is deliberate, not belt-and-braces: `stage`
   * has no NOT NULL and no default, and in SQL `NULL NOT IN ('won','lost')` evaluates
   * to NULL, not TRUE, so a stageless lead would be silently dropped from the queue
   * while `waitState()` in the renderer (Set.has(null) === false) still considers it
   * waiting. The two layers would disagree about who is owed a reply and the person
   * would simply never appear.
   *
   * A chat the owner threw out (`inbox_state` 'out': *Not a client*, every `leaveInbox`) is
   * owed no reply. The mark leaves `stage` and `first_reply_ts` as they were, so without this
   * test such a chat waits for ever, at the top of the oldest-first list and in the count.
   * The same NULL trap: `inbox_state <> 'out'` alone is NULL for a lead no rule has placed.
   * `ai_leads.waiting` is this rule (AI_WAITING_V17, schema v17; test/ai-views.test.mjs pins the two).
   */
  const WAITING_WHERE = `WHERE first_reply_ts IS NULL
                           AND (stage IS NULL OR stage NOT IN ('won','lost'))
                           AND (inbox_state IS NULL OR inbox_state <> 'out')`;

  /** `inboxState` and `offset` as for `listLeads`. */
  function waitingLeads({ limit = 50, offset = 0, inboxState = null } = {}) {
    // better-sqlite3 refuses a non-integer binding ("datatype mismatch"), so a
    // fractional limit must be truncated rather than passed through.
    const n = Math.trunc(Math.max(1, Math.min(500, Number(limit) || 50)));
    const skip = Math.trunc(Math.max(0, Number(offset) || 0));
    const sql = `SELECT * FROM leads ${WAITING_WHERE} ${inboxState ? 'AND inbox_state = ?' : ''}
                 ORDER BY COALESCE(first_inbound_ts, created) ASC, rowid ASC
                 LIMIT ? OFFSET ?`;
    const vals = inboxState ? [String(inboxState), n, skip] : [n, skip];
    return prep(sql).all(...vals).map((r) => unwrap('leads', r));
  }

  /**
   * How many are ACTUALLY owed a reply. `waitingLeads()` is capped, so its length is a
   * slice and must never be shown as a total — the page would tell the owner he has 50
   * people waiting when he has 400.
   */
  function countWaitingLeads() {
    return prep(`SELECT COUNT(*) AS n FROM leads ${WAITING_WHERE}`).get().n;
  }

  /**
   * The Leads page's "waiting on your first reply" count over every lead the list filter matches, by the page's own
   * rule (render.mjs waitState): no first reply and not won or lost. Unlike WAITING_WHERE it keeps a chat the owner
   * threw out of the inbox, as the page's cards do (LOW wave bona-1-P2: the page showed only the newest 200).
   */
  function countUnrepliedLeads({ stage = null, q = null } = {}) {
    const { where, vals } = leadFilter({ stage, q });
    return prep(`SELECT COUNT(*) AS n FROM leads WHERE first_reply_ts IS NULL AND (stage IS NULL OR stage NOT IN ('won','lost'))${where.length ? ` AND ${where.join(' AND ')}` : ''}`).get(...vals).n;
  }

  /* -------------------- touchpoints, stages -------------------- */

  function addTouchpoint(t) {
    const row = { ...t, id: t.id ?? newId('tp'), ts: toInt(t.ts ?? Date.now()) };
    insertRow('touchpoints', row);
    return unwrap('touchpoints', prep('SELECT * FROM touchpoints WHERE id = ?').get(row.id));
  }

  function touchpointsForLead(leadId, { limit = 500 } = {}) {
    return prep('SELECT * FROM touchpoints WHERE lead_id = ? ORDER BY ts ASC, rowid ASC LIMIT ?').all(String(leadId ?? ''), limit).map((r) => unwrap('touchpoints', r));
  }

  /**
   * Move a lead to a stage: one history row plus `stage`/`stage_ts` on the lead
   * (and `value_sar` when given). `actor` is `'owner'`, `'system'` or a name.
   */
  function setStage(leadId, stage, { actor = 'system', note = null, valueSar = undefined, now = Date.now() } = {}) {
    if (!STAGES.includes(stage)) throw new RangeError(`unknown stage ${stage}`);
    return transaction(() => {
      const lead = getLead(leadId);
      if (!lead) throw new RangeError(`unknown lead ${leadId}`);
      const patch = { stage, stage_ts: toInt(now), updated: toInt(now) };
      if (valueSar !== undefined && valueSar !== null) patch.value_sar = Number(valueSar);
      updateLead(leadId, patch);
      const row = { id: newId('st'), lead_id: String(leadId), stage, ts: toInt(now), actor: actor == null ? null : String(actor), note: note == null ? null : String(note) };
      prep('INSERT INTO lead_stage_history (id, lead_id, stage, ts, actor, note) VALUES (?,?,?,?,?,?)').run(row.id, row.lead_id, row.stage, row.ts, row.actor, row.note);
      return row;
    });
  }

  /**
   * Takes a stage move back as if it had not been made (lib/dashboard/stage-undo.mjs): the lead's stage, its date and its value are
   * those of `before`, the move's history row and event go, and its rows for the ad platforms are closed unsent. All or nothing, and
   * false when it cannot be whole: the lead was moved again since, or a platform may have the event already.
   */
  function undoStage({ leadId, historyId, eventId = null, before, now = Date.now() }) {
    return transaction(() => {
      if (stageHistory(leadId).at(-1)?.id !== historyId) return false;
      const rows = eventId ? prep('SELECT status, attempts, next_at FROM fanout WHERE event_id = ?').all(eventId) : [];
      if (rows.some((r) => r.status !== 'pending' || r.attempts > 0 || r.next_at <= toInt(now))) return false;
      prep('DELETE FROM lead_stage_history WHERE id = ?').run(historyId);
      if (eventId) {
        prep("UPDATE fanout SET status = 'skipped', last_error = 'undone' WHERE event_id = ?").run(eventId);
        prep('DELETE FROM events WHERE event_id = ?').run(eventId);
      }
      updateLead(leadId, { stage: before.stage, stage_ts: before.stage_ts, value_sar: before.value_sar, updated: toInt(now) });
      return true;
    });
  }

  function stageHistory(leadId) {
    return prep('SELECT * FROM lead_stage_history WHERE lead_id = ? ORDER BY ts ASC, rowid ASC').all(String(leadId ?? '')).map((r) => ({ ...r }));
  }

  /* -------------------- fan-out queue -------------------- */

  /** `holdMs`: due that much later. @returns {number} rows actually queued (a destination already queued for this event is left alone) */
  function enqueueFanout(eventId, dests, { now = Date.now(), holdMs = 0 } = {}) {
    let n = 0;
    for (const dest of dests) {
      if (!FANOUT_DESTS.includes(dest)) throw new RangeError(`unknown fan-out dest ${dest}`);
      n += prep('INSERT OR IGNORE INTO fanout (event_id, dest, status, attempts, next_at, last_error, response, ts) VALUES (?,?,\'pending\',0,?,NULL,NULL,?)')
        .run(String(eventId), dest, toInt(now + holdMs), toInt(now)).changes;
    }
    return n;
  }

  function dueFanout(now = Date.now(), { limit = 100 } = {}) {
    return prep("SELECT * FROM fanout WHERE status = 'pending' AND next_at <= ? ORDER BY next_at ASC, rowid ASC LIMIT ?").all(toInt(now), limit).map((r) => ({ ...r }));
  }

  function markFanout(eventId, dest, { status, attempts = undefined, nextAt = undefined, lastError = undefined, response = undefined } = {}) {
    if (!FANOUT_STATUSES.includes(status)) throw new RangeError(`unknown fan-out status ${status}`);
    const sets = ['status = ?'];
    const vals = [status];
    if (attempts !== undefined) { sets.push('attempts = ?'); vals.push(toInt(attempts)); }
    if (nextAt !== undefined) { sets.push('next_at = ?'); vals.push(toInt(nextAt)); }
    if (lastError !== undefined) { sets.push('last_error = ?'); vals.push(lastError == null ? null : String(lastError).slice(0, 500)); }
    if (response !== undefined) { sets.push('response = ?'); vals.push(response == null ? null : String(response).slice(0, 2000)); }
    vals.push(String(eventId), dest);
    return prep(`UPDATE fanout SET ${sets.join(', ')} WHERE event_id = ? AND dest = ?`).run(...vals).changes === 1;
  }

  function fanoutCounts() {
    const out = { pending: 0, sent: 0, failed: 0, skipped: 0 };
    for (const r of prep('SELECT status, COUNT(*) AS n FROM fanout GROUP BY status').all()) if (r.status in out) out[r.status] = r.n;
    return out;
  }

  /* -------------------- dashboard auth -------------------- */

  /**
   * Every session belongs to a person. `userId` is required: a session with no owner
   * would be handed to the owner by `team.ensureOwner()` on the next start-up (that
   * adoption exists only for sessions from before accounts).
   */
  function createAuthSession(token, {
    now = Date.now(), ttlMs = 30 * 86_400_000, ua = null, userId, method = null, deviceHash = null, deviceLabel = null,
  } = {}) {
    if (typeof userId !== 'string' || !userId) throw new TypeError('createAuthSession needs a userId');
    // `sid` names the session on My devices (v13); the token's hash never leaves the server.
    const sid = randomBytes(12).toString('hex');
    const text = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
    prep('INSERT OR REPLACE INTO auth_sessions (token_hash, created, expires, ua, user_id, sid, method, device_hash, device_label, last_used) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(tokenHash(token), toInt(now), toInt(now + ttlMs), ua == null ? null : String(ua).slice(0, 300), userId,
        sid, text(method, 20), text(deviceHash, 64), text(deviceLabel, 60), toInt(now));
    return { expires: now + ttlMs, sid };
  }

  function checkAuthSession(token, { now = Date.now() } = {}) {
    if (!token) return null;
    const row = prep('SELECT * FROM auth_sessions WHERE token_hash = ?').get(tokenHash(token));
    if (!row) return null;
    if (row.expires < now) { prep('DELETE FROM auth_sessions WHERE token_hash = ?').run(row.token_hash); return null; }
    return { ...row };
  }

  const deleteAuthSession = (token) => prep('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash(token)).changes === 1;

  /* -------------------- WhatsApp poller state -------------------- */

  function waCursorGet(instance) {
    const row = prep('SELECT * FROM wa_cursor WHERE instance = ?').get(String(instance ?? ''));
    return row ? { ...row } : null;
  }

  function waCursorSet(instance, { lastTs = null, lastRun = null, unmatched = null } = {}) {
    prep(`INSERT INTO wa_cursor (instance, last_ts, last_run, unmatched) VALUES (?,?,?,?)
          ON CONFLICT(instance) DO UPDATE SET last_ts = COALESCE(excluded.last_ts, last_ts), last_run = COALESCE(excluded.last_run, last_run), unmatched = COALESCE(excluded.unmatched, unmatched)`)
      .run(String(instance), toInt(lastTs), toInt(lastRun), toInt(unmatched));
    return waCursorGet(instance);
  }

  const waSeenHas = (keyId) => Boolean(prep('SELECT 1 FROM wa_seen WHERE key_id = ?').get(String(keyId ?? '')));
  const waSeenAdd = (keyId, ts = Date.now()) => prep('INSERT OR IGNORE INTO wa_seen (key_id, ts) VALUES (?,?)').run(String(keyId), toInt(ts)).changes === 1;
  const pruneWaSeen = (beforeTs) => prep('DELETE FROM wa_seen WHERE ts < ?').run(toInt(beforeTs)).changes;

  /* -------------------- ad spend -------------------- */

  function upsertSpend({ day, platform, campaign_id = '', campaign_name = null, spend_sar = 0, clicks = null, impressions = null, source_spend = null, source_currency = null, imported_at = null }) {
    prep(`INSERT INTO ad_spend (day, platform, campaign_id, campaign_name, spend_sar, clicks, impressions, source_spend, source_currency, imported_at) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(day, platform, campaign_id) DO UPDATE SET campaign_name = excluded.campaign_name, spend_sar = excluded.spend_sar, clicks = excluded.clicks, impressions = excluded.impressions, source_spend = excluded.source_spend, source_currency = excluded.source_currency, imported_at = excluded.imported_at`)
      .run(String(day), String(platform), String(campaign_id ?? ''), campaign_name == null ? null : String(campaign_name), Number(spend_sar) || 0, toInt(clicks), toInt(impressions), source_spend == null ? null : Number(source_spend), source_currency == null ? null : String(source_currency), toInt(imported_at));
    return true;
  }

  function listSpend({ fromDay = null, toDay = null, platform = null } = {}) {
    const where = [];
    const vals = [];
    if (fromDay) { where.push('day >= ?'); vals.push(String(fromDay)); }
    if (toDay) { where.push('day <= ?'); vals.push(String(toDay)); }
    if (platform) { where.push('platform = ?'); vals.push(String(platform)); }
    return prep(`SELECT * FROM ad_spend ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY day ASC, platform ASC, campaign_id ASC`).all(...vals).map((r) => ({ ...r }));
  }

  /* -------------------- misc -------------------- */

  const ping = () => prep('SELECT 1 AS ok').get().ok === 1;

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    stmts.clear();
    try { db.close(); } catch { /* already closed */ }
  }

  return {
    db, file, dataDir: inMemory ? null : path.dirname(file), transaction, ping, close,
    upsertSession, getSession, getSessionByRef,
    insertEvent, getEvent, eventsForSession, recentEvents, setEventLead,
    insertLead, getLead, getLeadByPhone, getLeadByJid, getLeadByLegacyId, updateLead, listLeads, countLeads, countUnrepliedLeads, waitingLeads, countWaitingLeads,
    addTouchpoint, touchpointsForLead, setStage, undoStage, stageHistory,
    enqueueFanout, dueFanout, markFanout, fanoutCounts,
    createAuthSession, checkAuthSession, deleteAuthSession,
    waCursorGet, waCursorSet, waSeenHas, waSeenAdd, pruneWaSeen,
    upsertSpend, listSpend,
  };
}

/**
 * Bring `db` (a raw DatabaseSync) up to `upTo`, one migration per transaction. `openDb`
 * always runs the whole chain; `upTo` exists so the tests can stop it early, build a
 * genuine older file and upgrade that — the only honest way to test a step that places
 * rows already in the file (v4).
 */
export function migrate(db, { upTo = SCHEMA_VERSION } = {}) {
  for (const m of MIGRATIONS) {
    if (m.version > upTo) continue;
    // BEGIN IMMEDIATE takes the write lock up front, so a concurrent opener (another
    // process's openDb on the same file) either gets here first and finishes its COMMIT
    // before we acquire the lock, or blocks (busy_timeout) until we finish ours — either
    // way the user_version read below is never stale, and a step already applied by the
    // other opener is skipped instead of re-run (e.g. into a "duplicate column" crash).
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = db.prepare('PRAGMA user_version').get().user_version;
      if (m.version <= current) {
        db.exec('ROLLBACK');
        continue;
      }
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
