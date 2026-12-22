// Config loading. Secrets live in ~/.secrets/*.env and are read HERE, inside Node —
// never through a shell (`cat`/`source` of a secret file is blocked by the auto-mode
// classifier, and shelling secrets out is how they end up in logs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_BROCHURE_PY_CMD } from './brochure.mjs';

/** Parse a dotenv-style file body. Supports `export K=v`, quotes and `#` comments. */
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '').trim();
    out[m[1]] = v;
  }
  return out;
}

export function readEnvFile(file) {
  try {
    return parseEnv(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

const HOME = os.homedir();
export const SECRET_FILES = {
  services: path.join(HOME, '.secrets', 'bona-services.env'),
  evolution: path.join(HOME, '.secrets', 'evolution-api.env'),
};

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(String(v)));

/**
 * Merge, in increasing precedence: defaults < ~/.secrets/evolution-api.env <
 * ~/.secrets/bona-services.env < process.env < overrides.
 * The systemd unit puts bona-services.env into process.env; reading the files here as
 * well means run-once.mjs works from a plain shell with no exports.
 */
export function loadConfig(overrides = {}) {
  const raw = {
    ...readEnvFile(SECRET_FILES.evolution),
    ...readEnvFile(SECRET_FILES.services),
  };
  for (const k of Object.keys({ ...raw, ...process.env })) {
    if (process.env[k] !== undefined && process.env[k] !== '') raw[k] = process.env[k];
  }
  const repo = overrides.repo || raw.BONA_REPO || path.join(HOME, 'bona-bot');
  const data = overrides.data || raw.BONA_DATA || path.join(HOME, 'bona-data');
  const cfg = {
    evolutionUrl: (raw.EVOLUTION_API_URL || '').replace(/\/+$/, ''),
    evolutionKey: raw.EVOLUTION_API_KEY || '',
    instance: raw.BONA_WA_INSTANCE || 'abdulaziz-personal',
    ownerJid: raw.BONA_OWNER_JID || '966593296933@s.whatsapp.net',
    groupMatch: raw.BONA_WA_GROUP_MATCH || 'bona',
    groupJids: String(raw.BONA_WA_GROUP_JIDS || '').split(/[,\s]+/).filter(Boolean),
    repo,
    data,
    intakeDir: path.join(data, 'intake'),
    statePath: path.join(data, 'intake-state.json'),
    lockPath: path.join(data, 'intake.lock'),
    pollMs: num(raw.BONA_POLL_MS, 20000),
    // 0 = discovery off. Default: off when BONA_WA_GROUP_JIDS names the group (each scan fans
    // out to one groupMetadata query per group -> rate-overlimit, see lib/groups.mjs scanDue),
    // every 5 min only when the group must be found by subject.
    groupScanMs: num(raw.BONA_GROUP_SCAN_MS, String(raw.BONA_WA_GROUP_JIDS || '').trim() ? 0 : 300000),
    claudeModel: raw.BONA_CLAUDE_MODEL || 'opus',
    claudeFallbackModel: raw.BONA_CLAUDE_FALLBACK_MODEL || null, // filled in below, from the EFFECTIVE main model
    claudeBin: raw.BONA_CLAUDE_BIN || 'claude',
    claudeTimeoutMs: num(raw.BONA_CLAUDE_TIMEOUT_MS, 600000),
    // argv ARRAY, never a shell string: nothing here is ever handed to a shell.
    pyCmd: String(raw.BONA_PY_CMD || '').trim()
      ? String(raw.BONA_PY_CMD).trim().split(/\s+/)
      : ['uv', 'run', '--with', 'pymupdf', '--with', 'pillow', 'python'],
    // The brochure step needs more than the extractor does: WeasyPrint (pinned) lays the pages
    // out, segno draws the QR — see DEFAULT_BROCHURE_PY_CMD in lib/brochure.mjs.
    brochurePyCmd: String(raw.BONA_BROCHURE_PY_CMD || '').trim()
      ? String(raw.BONA_BROCHURE_PY_CMD).trim().split(/\s+/)
      : [...DEFAULT_BROCHURE_PY_CMD],
    brochureTimeoutMs: num(raw.BONA_BROCHURE_TIMEOUT_MS, 600000),
    site: (raw.BONA_SITE || 'https://bona-real-estate.com').replace(/\/+$/, ''),
    maxPdfMb: num(raw.BONA_MAX_PDF_MB, 150), // real developer brochures are 50–80 MB (owner's files 2026-09-06)
    maxPdfPages: num(raw.BONA_MAX_PDF_PAGES, 120),
    // The size of the video that is COMMITTED, after ffmpeg has re-encoded it (H.264/AAC,
    // <=1080p, faststart — see lib/video.mjs). The clip is transcoded down once more if the
    // first pass misses it, and skipped rather than committed if it still does not fit: a
    // raw phone clip goes straight into git history and can never be taken back out.
    maxVideoMb: num(raw.BONA_MAX_VIDEO_MB, 25),
    // What may be DOWNLOADED. Bigger than the stored cap because the transcode is what
    // brings the size down; this only exists so a 2 GB clip cannot fill the disk.
    maxVideoInputMb: num(raw.BONA_MAX_VIDEO_INPUT_MB, 200),
    // ffmpeg/ffprobe. The static build on this box, not a system package: the unit's PATH
    // carries ~/.local/bin, and both are spawned with an argv array, never through a shell.
    ffmpegBin: raw.BONA_FFMPEG_BIN || path.join(HOME, '.local', 'bin', 'ffmpeg'),
    ffprobeBin: raw.BONA_FFPROBE_BIN || path.join(HOME, '.local', 'bin', 'ffprobe'),
    ffmpegTimeoutMs: num(raw.BONA_FFMPEG_TIMEOUT_MS, 600000),
    // The content matcher (lib/video-match.mjs): how sure the model has to be before a
    // captionless clip with no brochure near it is attached to a listing by what is IN it,
    // how many frames it looks at, and how far back the candidate list goes.
    videoMatchConfidence: num(raw.BONA_VIDEO_MATCH_CONFIDENCE, 0.75),
    videoMatchFrames: num(raw.BONA_VIDEO_MATCH_FRAMES, 4),
    videoMatchListings: num(raw.BONA_VIDEO_MATCH_LISTINGS, 15),
    // A captionless clip is matched to the brochure sent closest to it in time (lib/video.mjs
    // pickListingForVideo): how far apart they may be, and how long the clip waits for that
    // brochure to finish publishing before it gives up and asks for an id.
    videoWindowMin: num(raw.BONA_VIDEO_WINDOW_MIN, 15),
    videoWaitMin: num(raw.BONA_VIDEO_WAIT_MIN, 30),
    // The cap on the brochure the intake writes, not on the developer's original: brochure_pdf.py
    // scales its images down until it fits and refuses to write anything larger.
    maxBrochureMb: num(raw.BONA_MAX_BROCHURE_MB, 25),
    minImages: num(raw.BONA_MIN_IMAGES, 4),
    maxImages: num(raw.BONA_MAX_IMAGES, 10),
    minImageSide: num(raw.BONA_MIN_IMAGE_SIDE, 700),
    gitRemote: raw.BONA_GIT_REMOTE || 'origin',
    gitBranch: raw.BONA_GIT_BRANCH || 'main',
    liveCheckMs: num(raw.BONA_LIVE_CHECK_MS, 600000),
    // An edit the site shows (remove, hide/show, sold/reserved/available, price) is checked on the live
    // /social-catalogue.json (index.mjs watchEdit): the copy job to GitHub, deploy.yml's tests, TK sync, build and fact
    // sheets, and the Pages cache all come before it shows, so it gets an hour, not the brochure's 10 minutes. 0 = off.
    editLiveCheckMs: num(raw.BONA_EDIT_LIVE_CHECK_MS, 3600000),
    lockWaitMs: num(raw.BONA_LOCK_WAIT_MS, 900000),
    pageReadLongSide: num(raw.BONA_PAGE_READ_LONG_SIDE, 1600),
    // The unit-model price check (lib/model-prices.mjs) pays one confirmation call per page: a
    // brochure whose model prices would need more pages checked than this gets none of them.
    maxModelPricePages: num(raw.BONA_MAX_MODEL_PRICE_PAGES, 12),
    // ...and runs this many of those calls at once. Each is a `claude -p` — a node process of its own —
    // inside the daemon unit's MemoryMax (2G), beside the extractor and the daemon itself.
    modelPriceConcurrency: num(raw.BONA_MODEL_PRICE_CONCURRENCY, 2),
    sendReplies: bool(raw.BONA_SEND_REPLIES, true),
    ...overrides,
  };
  // The last-attempt rescue must be a DIFFERENT model, or a contract the main model keeps failing
  // is simply asked of it a third time — also when run-once's --model changed the main one.
  if (!cfg.claudeFallbackModel) cfg.claudeFallbackModel = cfg.claudeModel === 'opus' ? 'sonnet' : 'opus';
  return cfg;
}

/** Human-readable list of what is missing, so the daemon can refuse to start loudly. */
export function missingRequired(cfg) {
  const missing = [];
  if (!cfg.evolutionUrl) missing.push('EVOLUTION_API_URL');
  if (!cfg.evolutionKey) missing.push('EVOLUTION_API_KEY');
  return missing;
}
