// The dashboard pause for intake (Bona controls Phase 2, S5). The mirror writes
// <data>/switches/intake_enabled; '0' (or anything but '1') pauses, a missing file runs.
//
// While paused: nothing new starts (no poll, no queue drain, no start-up replay job); queued work
// is kept; a job already running finishes (the gate is looked at between jobs only). What the owner
// sends meanwhile is NOT marked seen, so nothing is lost: on resume the groups are read back to the
// last message that was seen (fetchUnseen) and handled in order. One reply per group and pause says
// that intake is paused.
import path from 'node:path';
import { isOn } from '../../../scripts/lib/pc-switch.mjs';
import { documentOf, isFromOwner, messageTs, textOf, videoOf } from './evolution.mjs';
import { parseCommand } from './commands.mjs';

/** The pause record starts this long before the pause was noticed (the poll runs every 20 s). */
export const PAUSE_SLACK_SEC = 300;
export const MAX_CATCHUP_PAGES = 20;

/** Is the intake switch on? `env.BONA_SWITCHES_DIR` wins, else <cfg.data>/switches. */
export function intakeSwitchOn(cfg, env = process.env) {
  return isOn('intake_enabled', { dir: env.BONA_SWITCHES_DIR || path.join(cfg.data, 'switches') });
}

export function createPauseGate({ state, switchOn, nowSec = () => Math.floor(Date.now() / 1000) }) {
  return {
    /** Reads the switch file; writes nothing. */
    paused: () => !switchOn(),
    /** Open the pause record (once), a little earlier than now. */
    enter() { state.startPause(nowSec() - PAUSE_SLACK_SEC); },
    /** Its start while a pause record is open (also after the switch came back, until the catch-up is done), else null. */
    since: () => state.raw.pause?.since ?? null,
    /** The catch-up is done. */
    leave() { state.endPause(); },
    notified: (jid) => Boolean(state.raw.pause?.notified?.includes(jid)),
    markNotified: (jid) => state.markPauseNotified(jid),
  };
}

/**
 * Every record in a group newer than `since` (epoch seconds), paging back (Evolution is newest-first)
 * until a whole page is older, the last page, or `maxPages`. A record with no usable time counts as new.
 */
export async function fetchSince(evo, jid, since, { pageSize = 30, maxPages = MAX_CATCHUP_PAGES } = {}) {
  const out = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const { records, pages } = await evo.findMessages(jid, { pageSize, page });
    let anyNew = false;
    for (const r of records) {
      const ts = messageTs(r);
      if (ts == null || ts >= since) { out.push(r); anyNew = true; }
    }
    if (!records.length || !anyNew || page >= (pages ?? 1)) break;
  }
  return out;
}

/**
 * What the poll reads, also after a pause: the newest page, and the pages behind it for as long as a page holds no
 * message that was seen. After a downtime more than one page can be new, and what is not read here is never done, and
 * nobody is told (C4b). Messages are marked seen oldest first, so behind a seen one there is nothing new. No limit: a limit would
 * skip the oldest ones in silence. Each message once: a new one that comes in between two reads moves the others down.
 */
export async function fetchUnseen(evo, jid, hasSeen, { pageSize = 30 } = {}) {
  const out = new Map();
  for (let page = 1; ; page += 1) {
    const { records, pages } = await evo.findMessages(jid, { pageSize, page });
    const before = out.size;
    for (const r of records) if (r?.key?.id) out.set(r.key.id, r);
    if (out.size === before || records.some((r) => r?.key?.id && hasSeen(r.key.id)) || page >= (pages ?? 1)) return [...out.values()];
  }
}

/** Has the owner sent something this pause is holding back (a file, a clip, a command) that is not yet seen? */
export function hasActionable(records, { ownerJid, hasSeen }) {
  return (records || []).some((r) => {
    if (!r?.key?.id || hasSeen(r.key.id) || !isFromOwner(r, ownerJid)) return false;
    if (documentOf(r)) return true;
    const video = videoOf(r);
    if (video) return !video.gifPlayback;
    const text = textOf(r).trim();
    return Boolean(text) && Boolean(parseCommand(text).cmd);
  });
}
