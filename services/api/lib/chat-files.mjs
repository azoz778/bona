/**
 * Files the team sends into a chat (2026-12-21 design-bona.md §2.2-2.3): photos, video, documents and voice notes.
 *
 * The bytes live ONLY under `${BONA_DATA}/chat-files/<yyyy-mm>/<24 hex>` (folders 0700, files 0600, random names: no lead, number or
 * client name in a path), never under public/, never behind a public or signed link. The row (`chat_files`, schema v16) says whose
 * chat the file belongs to; the thread serves it through one signed-in route that checks that (PR-2). A purge deletes the rows
 * (`purgeRows`, called by the purge subscriber, rows only); `sweepOrphans` (daily upkeep) deletes the bytes no row names.
 *
 * `sniffFile` decides the type from the FIRST BYTES and the extension; the type a browser declares is never believed. Anything
 * that could run or render as active content (svg, html, js, exe, scripts) is refused.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

export const CHAT_FILES_DIR = 'chat-files';
/** The most one file may weigh (design §2.3: the API unit has MemoryMax=512M; four copies of it are alive during a send). */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const KINDS = Object.freeze(['image', 'video', 'document', 'voice']);
/** A file this young is never swept: its row may not be written yet. */
export const SWEEP_MIN_AGE_MS = 60 * 60_000;
const FILE_ID_RE = /^cf-[0-9a-f]{24}$/;
const REL_RE = /^\d{4}-\d{2}\/[0-9a-f]{24}$/;

const refuse = (message) => Object.assign(new Error(message), { code: 'UNSUPPORTED' });
const ascii = (buf, from, to) => buf.subarray(from, to).toString('latin1');
const extOf = (name) => (/\.([A-Za-z0-9]{1,5})$/.exec(String(name ?? '').trim())?.[1] ?? '').toLowerCase();

/** Bidi controls (LRM, RLM, ALM, embeddings and overrides, isolates): never in a stored name. */
const BIDI_RE = /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g;

/**
 * A file name safe to show and to send: no path, no control or bidi character, at most 120 characters. With `ext` (the DETECTED type's
 * extension; Evolution types a file by its name) the name ends in exactly that extension, whatever the uploader wrote.
 */
export function cleanName(name, ext = '') {
  let s = String(name ?? '').split(/[\\/]/).pop() ?? '';
  s = s.replace(/[\u0000-\u001f\u007f]/g, '').replace(BIDI_RE, '').replace(/\s+/g, ' ').trim();
  if (ext) s = s.replace(/\.[A-Za-z0-9]{1,5}$/, '').trim();
  const tail = ext ? `.${ext}` : (extOf(s) ? `.${extOf(s)}` : '');
  if (!ext && tail) s = s.slice(0, -tail.length);
  if (s.length > 120 - tail.length) s = s.slice(0, 120 - tail.length).trimEnd();
  if (!s || s === '.' || s === '..') s = 'file';
  return `${s}${tail}`;
}

const OFFICE = {
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** The entry names of a zip's central directory, or null when it cannot be read (bounded: at most 20000 entries). */
function zipNames(b) {
  const from = Math.max(0, b.length - 22 - 65535);
  let eocd = -1;
  for (let i = b.length - 22; i >= from; i -= 1) { if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) return null;
  const count = b.readUInt16LE(eocd + 10);
  let off = b.readUInt32LE(eocd + 16);
  const names = new Set();
  for (let n = 0; n < count && n < 20000; n += 1) {
    if (off + 46 > b.length || b.readUInt32LE(off) !== 0x02014b50) return null;
    const nameLen = b.readUInt16LE(off + 28);
    const extraLen = b.readUInt16LE(off + 30);
    const commentLen = b.readUInt16LE(off + 32);
    if (off + 46 + nameLen > b.length) return null;
    names.add(b.subarray(off + 46, off + 46 + nameLen).toString('utf8'));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}
const OFFICE_DIR = { docx: 'word/', xlsx: 'xl/', pptx: 'ppt/' };

/** Handler types ('vide', 'soun', ...) of the tracks of an mp4/mov, read from moov > trak > mdia > hdlr; null when no moov is found. */
function mp4Handlers(b) {
  const out = [];
  let sawMoov = false;
  const walk = (from, to, depth) => {
    let off = from;
    while (off + 8 <= to && depth < 5) {
      let size = b.readUInt32BE(off);
      const type = ascii(b, off + 4, off + 8);
      if (size === 1) { if (off + 16 > to) return; size = Number(b.readBigUInt64BE(off + 8)); }
      if (size === 0) size = to - off;
      if (size < 8 || off + size > to) return;
      if (type === 'moov') sawMoov = true;
      if (type === 'moov' || type === 'trak' || type === 'mdia') walk(off + 8, off + size, depth + 1);
      else if (type === 'hdlr' && off + 20 <= to) out.push(ascii(b, off + 16, off + 20));
      off += size;
    }
  };
  walk(0, b.length, 0);
  return sawMoov ? out : null;
}
/** Markup and script signatures a plain-text file must not carry anywhere (a renamed page, svg or script). */
const SCRIPT_TAG = /^\s*(?:!doctype|html|svg|script|\?xml|iframe|object|embed|body|meta|link\b)/i;
const TAG_HANDLER = /^[a-z][^>]*\son[a-z]+\s*=/i;
/**
 * True when the text carries a script or markup signature. Linear in the file: the whole text is tested only for a shebang and
 * `javascript:`, and each "<" is looked at once, over a bounded stretch (at most 300 characters, never past the next "<"), so
 * crafted input like "<a<a<a..." cannot make it backtrack.
 */
function scriptySignature(text) {
  if (text.startsWith('#!') || /javascript\s*:/i.test(text)) return true;
  let i = text.indexOf('<');
  while (i !== -1) {
    const next = text.indexOf('<', i + 1);
    const end = Math.min(next === -1 ? text.length : next, i + 1 + 305);
    const seg = text.slice(i + 1, end);
    if (SCRIPT_TAG.test(seg) || TAG_HANDLER.test(seg)) return true;
    i = next;
  }
  return false;
}

/**
 * @param {Buffer} buf
 * @param {string} [fileName]  only its extension counts, and only for the formats a header cannot tell apart (office, text)
 * @param {string} [declaredMime]  ignored for the decision (kept for the signature: a browser's word is no proof)
 * @returns {{ mime: string, ext: string, kind: 'image'|'video'|'document'|'voice' }}  throws `{ code: 'UNSUPPORTED' }`
 */
export function sniffFile(buf, fileName = '', declaredMime = '') { // eslint-disable-line no-unused-vars
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw refuse('empty file');
  const ext = extOf(fileName);
  const b = buf;
  if (ascii(b, 0, 5) === '%PDF-') return { mime: 'application/pdf', ext: 'pdf', kind: 'document' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg', kind: 'image' };
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png', kind: 'image' };
  if (ascii(b, 0, 4) === 'GIF8') return { mime: 'image/gif', ext: 'gif', kind: 'image' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp', kind: 'image' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE') return { mime: 'audio/wav', ext: 'wav', kind: 'voice' };
  if (ascii(b, 0, 4) === 'OggS') return { mime: 'audio/ogg', ext: 'ogg', kind: 'voice' };
  // Matroska / WebM: a browser's recording (MediaRecorder). Treated as audio; a webm video is not offered.
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { mime: 'audio/webm', ext: 'webm', kind: 'voice' };
  // ADTS AAC (0xFFF1 / 0xFFF9, layer bits 00), then MPEG audio (ID3 tag, or a frame sync with a real layer).
  if (b[0] === 0xff && (b[1] === 0xf1 || b[1] === 0xf9)) return { mime: 'audio/aac', ext: 'aac', kind: 'voice' };
  const mpegFrame = b.length >= 4 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && ((b[1] >> 3) & 3) !== 1 && ((b[1] >> 1) & 3) !== 0
    && (b[2] >> 4) !== 0 && (b[2] >> 4) !== 15 && ((b[2] >> 2) & 3) !== 3 && b[1] !== 0xfe; // FF FE is a UTF-16 byte order mark, never audio here
  if (ascii(b, 0, 3) === 'ID3' || mpegFrame) return { mime: 'audio/mpeg', ext: 'mp3', kind: 'voice' };
  if (b.length >= 12 && ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12);
    if (brand === 'M4A ' || brand === 'M4B ') return { mime: 'audio/mp4', ext: 'm4a', kind: 'voice' };
    if (brand === 'qt  ' || /^(heic|heix|hevc|hevx|mif1|msf1|avif)$/.test(brand)) return { mime: brand === 'qt  ' ? 'video/quicktime' : 'image/heic', ext: brand === 'qt  ' ? 'mov' : 'heic', kind: 'document' };
    if (/^(isom|iso2|iso4|iso5|iso6|mp41|mp42|avc1|3gp\w|3g2\w|dash|M4V )/.test(brand)) {
      // A generic brand can hold audio only (a browser's recording): audio when the tracks are sound and none is video.
      const hs = mp4Handlers(b);
      if (hs && hs.includes('soun') && !hs.includes('vide')) return { mime: 'audio/mp4', ext: 'm4a', kind: 'voice' };
      return /^3g/.test(brand) ? { mime: 'video/3gpp', ext: '3gp', kind: 'video' } : { mime: 'video/mp4', ext: 'mp4', kind: 'video' };
    }
    throw refuse('unknown mp4 brand');
  }
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) {
    if (['doc', 'xls', 'ppt'].includes(ext)) return { mime: OFFICE[ext], ext, kind: 'document' };
    throw refuse('office file without a known extension');
  }
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    if (['docx', 'xlsx', 'pptx'].includes(ext)) {
      const names = zipNames(b);
      if (names && names.has('[Content_Types].xml') && [...names].some((n) => n.startsWith(OFFICE_DIR[ext]))) return { mime: OFFICE[ext], ext, kind: 'document' };
      throw refuse('zip is not that office file');
    }
    throw refuse('zip is not an office file');
  }
  if (['txt', 'csv'].includes(ext)) {
    // Plain text: no NUL byte and no script or markup signature anywhere in the file (a renamed page, svg or script is not text).
    if (!b.includes(0) && !scriptySignature(b.toString('utf8'))) {
      return { mime: ext === 'csv' ? 'text/csv' : 'text/plain', ext, kind: 'document' };
    }
  }
  throw refuse('file type not allowed');
}

/** Riyadh is UTC+3 all year. */
const monthDir = (t) => new Date(t + 3 * 3_600_000).toISOString().slice(0, 7);

/**
 * @param {{ db: ReturnType<import('./db.mjs').openDb>, dataDir: string|null, now?: () => number, log?: Function }} o
 *   `dataDir` null (an in-memory store) = every write is refused with `no_data_dir`.
 */
export function createChatFiles({ db, dataDir, now = () => Date.now(), log = () => {} } = {}) {
  if (!db?.db) throw new TypeError('createChatFiles needs the db store');
  const root = dataDir ? path.join(dataDir, CHAT_FILES_DIR) : null;
  const prep = (sql) => db.db.prepare(sql);
  const plain = (r) => (r ? { ...r, meta: r.meta ? safeJson(r.meta) : null } : null);
  const safeJson = (t) => { try { return JSON.parse(t); } catch { return null; } };

  /**
   * ONE rule for the storage folder: `true` when it is absent (nothing there yet) or a real directory; `false`, logged with the code
   * `root_link`, when it is a link or not a directory. Used by store, open and the sweep, so files are never written or served
   * where the sweep will not delete them.
   */
  function rootOk(where) {
    try {
      if (fs.lstatSync(root).isDirectory()) return true;
    } catch (err) {
      if (err?.code === 'ENOENT') return true;
    }
    log({ evt: 'chat_files.root_link', code: 'root_link', where });
    return false;
  }
  function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }
  const absOf = (rel) => (root && REL_RE.test(String(rel)) ? path.join(root, rel) : null);

  /**
   * Write the bytes, then the row. Returns the row. The type is sniffed here (the caller's word is not asked), the name cleaned.
   * @param {{ leadId: string, userId?: string|null, buf: Buffer, name?: string, kind?: string, meta?: object|null }} o
   *   `kind: 'voice'` demands audio bytes (a recording), else the sniffed kind wins; a mismatch is refused.
   */
  function store({ leadId, userId = null, buf, name = '', kind = 'auto', meta = null } = {}) {
    if (!root) throw Object.assign(new Error('no data dir'), { code: 'no_data_dir' });
    if (typeof leadId !== 'string' || !leadId) throw new RangeError('leadId is required');
    if (!Buffer.isBuffer(buf) || buf.length > MAX_FILE_BYTES) throw Object.assign(new Error('file too big'), { code: 'too_big' });
    if (!rootOk('store')) throw Object.assign(new Error('chat-files folder is a link'), { code: 'root_link' });
    const s = sniffFile(buf, name);
    if (kind === 'voice' && s.kind !== 'voice') throw refuse('not audio');
    const t = now();
    const hex = randomBytes(12).toString('hex');
    const rel = `${monthDir(t)}/${hex}`;
    const abs = path.join(root, rel);
    ensureDir(path.dirname(abs));
    fs.writeFileSync(abs, buf, { mode: 0o600, flag: 'wx' });
    const row = {
      file_id: `cf-${hex}`, lead_id: leadId, user_id: userId, kind: s.kind, mime: s.mime, name: cleanName(name, s.ext),
      size: buf.length, rel_path: rel, sha256: createHash('sha256').update(buf).digest('hex'), meta: meta ? JSON.stringify(meta) : null, created: t,
    };
    try {
      prep(`INSERT INTO chat_files (file_id, lead_id, user_id, kind, mime, name, size, rel_path, sha256, meta, created) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(row.file_id, row.lead_id, row.user_id, row.kind, row.mime, row.name, row.size, row.rel_path, row.sha256, row.meta, row.created);
    } catch (err) {
      try { fs.unlinkSync(abs); } catch { /* nothing to undo */ }
      throw err;
    }
    return plain(row);
  }

  const get = (fileId) => (FILE_ID_RE.test(String(fileId ?? '')) ? plain(prep('SELECT * FROM chat_files WHERE file_id = ?').get(String(fileId))) : null);
  const forLead = (leadId) => prep('SELECT * FROM chat_files WHERE lead_id = ? ORDER BY created ASC, file_id ASC').all(String(leadId ?? '')).map(plain);

  /** `{ row, file }` (absolute path) of a stored file that is still on disk, or null. The caller checks the chat. */
  function open(fileId) {
    const row = get(fileId);
    const file = row ? absOf(row.rel_path) : null;
    if (!row || !file) return null;
    if (!rootOk('open')) return null;
    try {
      if (!fs.lstatSync(path.dirname(file)).isDirectory()) return null;
      const st = fs.lstatSync(file);
      return st.isFile() ? { row, file, bytes: st.size } : null;
    } catch { return null; }
  }
  /** The bytes of a stored file, or null. */
  function read(fileId) {
    const o = open(fileId);
    return o ? fs.readFileSync(o.file) : null;
  }
  /** The bytes as base64 (what Evolution is given), or null. */
  const base64Of = (fileId) => read(fileId)?.toString('base64') ?? null;

  /** Delete one file and its row (a send that definitely failed). A link from an outbox row is cleared too. */
  function remove(fileId) {
    const row = get(fileId);
    if (!row) return false;
    const file = absOf(row.rel_path);
    prep('UPDATE wa_outbox SET attach_id = NULL WHERE attach_id = ? AND status = \'failed\'').run(row.file_id);
    prep('DELETE FROM chat_files WHERE file_id = ?').run(row.file_id);
    if (file) { try { fs.unlinkSync(file); } catch { /* already gone: the sweep is the backstop */ } }
    return true;
  }

  /** The purge subscriber's part: rows ONLY (a subscriber never touches more). The bytes go with the next `sweepOrphans`. */
  function purgeRows(leadId) {
    const id = String(leadId ?? '');
    const files = prep('DELETE FROM chat_files WHERE lead_id = ?').run(id).changes;
    const ledger = prep('DELETE FROM chat_property_files WHERE lead_id = ?').run(id).changes;
    prep('UPDATE wa_outbox SET attach_id = NULL WHERE lead_id = ? AND attach_id IS NOT NULL').run(id);
    return { files, ledger };
  }

  /**
   * Daily upkeep: delete every file under chat-files/ that no row names (older than SWEEP_MIN_AGE_MS), then empty month folders.
   * Never throws; returns what it did.
   */
  function sweepOrphans() {
    const out = { removed: 0, kept: 0, errors: 0 };
    if (!root) return out;
    if (!rootOk('sweep')) return out;
    if (!fs.existsSync(root)) return out;
    let known;
    try { known = new Set(prep('SELECT rel_path FROM chat_files').all().map((r) => r.rel_path)); } catch { out.errors += 1; return out; }
    const t = now();
    let months = [];
    try { months = fs.readdirSync(root); } catch { out.errors += 1; return out; }
    // Never follow a link: every path under the folder is checked with lstat, a link is skipped and logged, never read or deleted through.
    const realDir = (p) => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };
    for (const m of months) {
      if (!/^\d{4}-\d{2}$/.test(m)) continue;
      const dir = path.join(root, m);
      if (!realDir(dir)) { out.skippedLinks = (out.skippedLinks ?? 0) + 1; log({ evt: 'chat_files.sweep_link', what: 'month' }); continue; }
      let names = [];
      try { names = fs.readdirSync(dir); } catch { out.errors += 1; continue; }
      for (const n of names) {
        const rel = `${m}/${n}`;
        if (known.has(rel)) { out.kept += 1; continue; }
        try {
          const st = fs.lstatSync(path.join(dir, n));
          if (st.isSymbolicLink()) { out.skippedLinks = (out.skippedLinks ?? 0) + 1; log({ evt: 'chat_files.sweep_link', what: 'file' }); continue; }
          if (!st.isFile() || t - st.mtimeMs < SWEEP_MIN_AGE_MS) { out.kept += 1; continue; }
          fs.unlinkSync(path.join(dir, n));
          out.removed += 1;
        } catch { out.errors += 1; }
      }
      try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch { /* not empty or gone */ }
    }
    if (out.removed || out.errors) log({ evt: 'chat_files.sweep', removed: out.removed, errors: out.errors });
    return out;
  }

  return { store, get, forLead, open, read, base64Of, remove, purgeRows, sweepOrphans, root };
}
