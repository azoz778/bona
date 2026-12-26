// Durable state for the daemon: which messages we already handled, which groups we
// already greeted, which PDF hashes are already live, and — so that a crash between
// "seen" and "published" cannot lose a brochure — a record per PDF, clip, unreadable file and
// owner command (kind 'command': `text`, and `pushStartedAt` once its push may have landed). A job is written
// as `pending` BEFORE the message id is marked seen, and only becomes `done` once the
// pipeline has answered; `pendingJobs()` is replayed on startup.
// Atomic writes (tmp + rename) so a kill mid-write cannot corrupt it.
import fs from 'node:fs';
import path from 'node:path';

const EMPTY = () => ({
  version: 2,
  // Every kept id, oldest first, of all groups together: what a release before 23 Dec 2026 reads, so going back to
  // one replays nothing. Written beside seenByGroup, which only adds the group of each id.
  seenMessageIds: [],
  seenByGroup: {}, // group jid -> its last MAX_SEEN_PER_GROUP message ids, oldest first
  announcedGroups: [],
  bySha256: {}, // sha256 -> { slug, id, url, at }
  jobs: {},     // messageId -> { id, jid, key, caption, fileName, pdfPath, sha, status, attempts, at, ts }
                //   runStartedAt: set while a run of it is in flight (index.mjs drain); still there at a start = killed in it
                //   video jobs add: kind:'video', fileLength, videoPath, waitingFor, waitSince, waitNotified, wakeSeen[],
                //   contentTried (the lib/video-match.mjs pass has been paid for once — a parked clip
                //   is re-queued on every new brochure and must not buy a model call each time) and
                //   contentSaw {listingId, confidence, candidates} (what that one pass concluded, kept
                //   because the clip usually parks afterwards and only asks about itself much later)
  lastError: null,
  lastPublishedAt: null,
  pause: null,  // while the dashboard pauses intake: { since: epoch seconds (a little before it was noticed), notified: [group jids told once] }
});

/**
 * Seen ids kept per group. A busy group must never push out the ids of a quiet one: each poll reads the newest 30
 * messages of EACH group again, and back to the first seen one (lib/pause.mjs fetchUnseen), and an id that is gone is a
 * new message (bona.u21.race.1).
 */
const MAX_SEEN_PER_GROUP = 1000;
/** Ids whose group is not known: the flat list of an older state file. Nothing is added to it, so nothing drops out. */
const MAX_SEEN_NO_GROUP = 2000;
const MAX_JOBS = 200;
/** After this many failed runs a job stops being replayed on startup. */
export const MAX_JOB_ATTEMPTS = 3;
// A provider quota is temporary, not a bad brochure. Retry conservatively without
// consuming the three real-failure attempts or requiring a daemon restart.
export const QUOTA_RETRY_MS = 60 * 60 * 1000;
/**
 * The provider's quota in claude.mjs's error text (bona.u21.cor.1). Only in the text of a `claude -p` that FAILED, and
 * only before a "{" or a quote: that module's other errors quote the model's answer ("no JSON object in the model
 * output: …", "model output failed the contract: …"), and a failed call can carry one too. There "429" is an area and
 * "limit" a word of the brochure, and a job must not wait for ever on those.
 */
const QUOTA_ERROR_RE = /^claude -p (?:failed|exited \w+): [^{"]*?(?:\b(?:session|weekly|usage|rate|\d+[ -]hour)[ _-]limit|\btoo many requests\b|\bhit your (?:\w+ )?limit|(?<![\d.,])429(?![.,]?\d))/i;

export function createState(file) {
  let data = EMPTY();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    data = { ...EMPTY(), ...parsed };
  } catch { /* first run */ }
  const seen = new Map(data.seenMessageIds.map((id) => [id, ''])); // message id -> group jid ('' = not known), oldest first
  for (const [jid, ids] of Object.entries(data.seenByGroup || {})) for (const id of ids) seen.set(id, jid);

  function pruneJobs() {
    const entries = Object.entries(data.jobs || {});
    if (entries.length <= MAX_JOBS) return;
    const done = entries.filter(([, j]) => j.status !== 'pending').sort((a, b) => String(a[1].at).localeCompare(String(b[1].at)));
    for (const [id] of done.slice(0, entries.length - MAX_JOBS)) delete data.jobs[id];
  }

  /** The newest ids of each group on its own, into both fields. */
  function keepSeen() {
    const groups = {};
    const kept = [];
    for (const [id, jid] of [...seen].reverse()) {
      const ids = (groups[jid] ??= []);
      if (ids.length >= (jid ? MAX_SEEN_PER_GROUP : MAX_SEEN_NO_GROUP)) continue;
      ids.push(id);
      kept.push(id);
    }
    delete groups[''];
    for (const ids of Object.values(groups)) ids.reverse();
    data.seenMessageIds = kept.reverse();
    data.seenByGroup = groups;
  }

  function save() {
    keepSeen();
    pruneJobs();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
    fs.renameSync(tmp, file);
  }

  return {
    get raw() { return data; },
    file,
    hasSeen: (id) => seen.has(id),
    /** `jid`: the message's group; a message with a job (addJob comes first) has it there. */
    markSeen(id, jid = data.jobs[id]?.jid) { if (id && !seen.has(id)) { seen.set(id, jid || ''); save(); } },
    /** Seed every id in a chat without acting on it (first run: do not republish history). */
    markSeenBulk(ids, jid = '') {
      let changed = false;
      for (const id of ids) if (id && !seen.has(id)) { seen.set(id, jid); changed = true; }
      if (changed) save();
    },
    isAnnounced: (jid) => data.announcedGroups.includes(jid),
    markAnnounced(jid) { if (!data.announcedGroups.includes(jid)) { data.announcedGroups.push(jid); save(); } },
    publishedFor: (sha) => data.bySha256[sha] || null,
    recordPublished(sha, info) { data.bySha256[sha] = { ...info, at: new Date().toISOString() }; data.lastPublishedAt = new Date().toISOString(); save(); },

    /**
     * The "is this brochure already live?" question, asked on EVERY pass over a PDF —
     * a replay included.
     *
     * A replay used to be exempt, on the reasoning that a job only comes back when it
     * failed. It also comes back when it *succeeded* and the process died before the job
     * could be closed: the push has landed, the sha is recorded, and the downloaded PDF is
     * still on disk. Skipping the check there publishes the same brochure a second time —
     * a second listing id, a second commit, a second card on the site.
     *
     * Returns null when the job should go ahead, otherwise the listing that is already live
     * plus the outcome to close this job with: `done` when this very message is the one
     * that published it (our own push, finished late), `duplicate` when the owner has sent
     * a brochure that is already on the site.
     *
     * A dry run is exempt by design: it writes nothing and the owner asked for a preview.
     *
     * @param {{ sha: string, messageId?: string|null, dryRun?: boolean }} q
     */
    duplicateGuard({ sha, messageId = null, dryRun = false }) {
      if (dryRun) return null;
      const published = sha ? data.bySha256[sha] : null;
      if (!published) return null;
      const outcome = published.messageId && published.messageId === messageId ? 'done' : 'duplicate';
      return { published, outcome };
    },

    /**
     * The publish bookkeeping, as ONE atomic write: the sha becomes "already live" and the
     * job closes in the same tmp+rename. Two separate saves leave a window in between, and
     * a crash inside it is exactly the replay that publishes twice. Call this inside the
     * repo lock, the instant the push lands and BEFORE any reply goes out — a reply can be
     * retried, a second commit cannot be taken back.
     *
     * `messageId` is stored alongside the listing so a later replay can tell "my own push
     * finished" apart from "the owner sent this brochure again".
     */
    completePublish({ sha, messageId = null, id, slug, url }) {
      const at = new Date().toISOString();
      if (sha) data.bySha256[sha] = { id, slug, url, messageId, at };
      data.lastPublishedAt = at;
      if (messageId && data.jobs[messageId]) data.jobs[messageId] = { ...data.jobs[messageId], status: 'done', doneAt: at };
      // The same bytes failed before and were sent again (or `retry`): that older job is answered by this publish. Left
      // open, a later start would run it, and put the listing back when it was removed in between.
      for (const job of Object.values(data.jobs)) {
        if (sha && job.sha === sha && job.status === 'pending') data.jobs[job.id] = { ...job, status: 'duplicate', retryAt: null, doneAt: at };
      }
      save();
      return sha ? data.bySha256[sha] : null;
    },
    forgetPublished(predicate) {
      let changed = false;
      for (const [sha, info] of Object.entries(data.bySha256)) {
        if (predicate(info, sha)) { delete data.bySha256[sha]; changed = true; }
      }
      if (changed) save();
    },
    /**
     * A video job's close, as ONE write with what it produced — the counterpart of
     * completePublish() for a clip. Call it inside the repo lock the instant the push lands
     * (publishEdit's `onPushed`), never after the reply; and again for a replay that found
     * the clip already on the listing.
     */
    completeVideo({ messageId, id = null, src = null }) {
      if (!messageId || !data.jobs[messageId]) return null;
      const at = new Date().toISOString();
      data.jobs[messageId] = { ...data.jobs[messageId], status: 'done', doneAt: at, listingId: id, videoSrc: src, waitingFor: null };
      data.lastPublishedAt = at;
      save();
      return data.jobs[messageId];
    },
    /** The listing a PDF message published (completePublish keeps the message id), or null. */
    publishedByMessage(messageId) {
      if (!messageId) return null;
      for (const info of Object.values(data.bySha256)) if (info?.messageId === messageId) return info;
      return null;
    },
    /**
     * Un-see messages so the next poll handles them again, dropping any stale job record so
     * the replay starts clean. A recovery tool (services/intake/unsee.mjs) for messages an
     * older daemon swallowed — the daemon itself never calls this.
     * @returns {number} how many ids were actually forgotten
     */
    forgetSeen(ids) {
      let n = 0;
      for (const id of ids || []) {
        const wasSeen = seen.delete(id);
        const hadJob = Boolean(data.jobs[id]);
        if (hadJob) delete data.jobs[id];
        if (wasSeen || hadJob) n += 1;
      }
      if (n) save();
      return n;
    },
    // ---- the dashboard pause (lib/pause.mjs) ----------------------------
    /** Open a pause record; a second call keeps the first cursor. */
    startPause(since) { if (!data.pause) { data.pause = { since, notified: [] }; save(); } },
    markPauseNotified(jid) { if (data.pause && !data.pause.notified.includes(jid)) { data.pause.notified.push(jid); save(); } },
    endPause() { if (data.pause) { data.pause = null; save(); } },
    setError(err) { data.lastError = err ? { message: String(err), at: new Date().toISOString() } : null; save(); },

    // ---- durable PDF jobs -------------------------------------------------
    /**
     * Record a job as `pending`. Call this BEFORE markSeen(), never after.
     * `closes`: the job that asked for this one (the `retry` command), done in the same write: no crash can
     * leave both to be replayed.
     */
    addJob(job, { closes = null } = {}) {
      if (!job?.id) return null;
      const existing = data.jobs[job.id];
      data.jobs[job.id] = {
        attempts: 0,
        ...existing,
        ...job,
        status: 'pending',
        at: existing?.at || new Date().toISOString(),
      };
      if (closes && data.jobs[closes]) data.jobs[closes] = { ...data.jobs[closes], status: 'done', doneAt: new Date().toISOString() };
      save();
      return data.jobs[job.id];
    },
    getJob: (id) => data.jobs[id] || null,
    updateJob(id, patch) {
      if (!data.jobs[id]) return null;
      data.jobs[id] = { ...data.jobs[id], ...patch };
      save();
      return data.jobs[id];
    },
    /** The pipeline answered (published, rejected, dry run): stop replaying it. */
    finishJob(id, outcome = 'done') {
      if (!data.jobs[id]) return null;
      data.jobs[id] = { ...data.jobs[id], status: outcome, doneAt: new Date().toISOString() };
      save();
      return data.jobs[id];
    },
    /**
     * The job threw. Keep it pending until MAX_JOB_ATTEMPTS, then give up on it.
     * Only a job still in flight can fail: one already closed — completePublish() /
     * completeVideo() ran and then the WhatsApp reply threw — stays closed. Reopening it
     * would replay a finished publish (Codex review, 2026-09-06).
     * `quota`: the provider answered 429, whatever the wording. (Not claude.mjs's `err.fatal`: that also looks for
     * the words anywhere in the text, so in a model answer that a failed call printed.)
     * `final`: no second try, whatever the error (an owner command, index.mjs drain()).
     * `stopped`: the bot was being stopped, and systemd's SIGTERM ends the helpers too: no try, the next start runs it.
     */
    failJob(id, message, { now = Date.now(), quota = false, final = false, stopped = false } = {}) {
      const job = data.jobs[id];
      if (!job) return null;
      if (job.status !== 'pending') return job;
      if (!final && (quota || QUOTA_ERROR_RE.test(String(message || '')))) {
        data.jobs[id] = { ...job, runStartedAt: null, lastError: String(message).slice(0, 300), retryAt: new Date(now + QUOTA_RETRY_MS).toISOString() };
        save();
        return data.jobs[id];
      }
      const attempts = (job.attempts ?? 0) + (stopped ? 0 : 1);
      data.jobs[id] = {
        ...job,
        attempts,
        retryAt: null,
        runStartedAt: null, // counted here: not once more when the bot is killed before the group is told
        lastError: message ? String(message).slice(0, 300) : null,
        status: final || attempts >= MAX_JOB_ATTEMPTS ? 'failed' : 'pending',
      };
      save();
      return data.jobs[id];
    },
    /** Oldest first, so a queue replayed on startup keeps its order. */
    pendingJobs({ now = Date.now(), retriesOnly = false, activeIds = [] } = {}) {
      return Object.values(data.jobs || {})
        .filter((j) => j.status === 'pending'
          && (!j.retryAt || Date.parse(j.retryAt) <= now)
          && (!retriesOnly || Boolean(j.retryAt))
          && !activeIds.includes(j.id))
        .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    },
    save,
  };
}
