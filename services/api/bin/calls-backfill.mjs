#!/usr/bin/env node
/**
 * One time (docs/superpowers/plans/2026-12-13-bona-calls-page.md §1): the website calls that ended before the Calls
 * page existed, from `<data>/calls.jsonl` (rows with engine "webcall"), into the `calls` table. Retell rows are
 * skipped (owner, 13 Dec 2026). Safe to run again: a call already there is left as it is. Prints counts only.
 *
 *   node bin/calls-backfill.mjs [--data DIR] [--apply]     (without --apply: counts what it would add, writes nothing)
 *
 * The phone line's calls come in through the PC's uploader (bona-line call_upload.py), not through this script.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../lib/db.mjs';
import { createCalls, WEB_CALL_ID_RE } from '../lib/calls.mjs';

/** The webcall rows of calls.jsonl's text -> addWeb arguments (a line that does not parse is skipped). */
export function webRows(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r || r.engine !== 'webcall' || typeof r.callId !== 'string' || !WEB_CALL_ID_RE.test(r.callId)) continue;
    const ended = Date.parse(r.ts);
    const seconds = Math.max(0, Math.round(Number(r.seconds) || 0));
    if (!Number.isFinite(ended)) continue;
    out.push({
      callId: r.callId, startedAt: ended - seconds * 1000, seconds, locale: r.locale ?? null, page: r.page ?? null,
      endedBy: r.endedBy ?? null, leadId: typeof r.leadId === 'string' ? r.leadId : null,
      leadCaptured: r.leadCaptured === true, shown: Array.isArray(r.shown) ? r.shown : [],
      transcript: typeof r.transcript === 'string' ? r.transcript : '',
    });
  }
  return out;
}

export function backfill({ dataDir, apply = false, log = console.log }) {
  const file = path.join(dataDir, 'calls.jsonl');
  const rows = fs.existsSync(file) ? webRows(fs.readFileSync(file, 'utf8')) : [];
  const dbFile = path.join(dataDir, 'bona.db');
  if (!apply) return preview({ dbFile, rows, log });
  const db = openDb(dbFile);
  try {
    const calls = createCalls({ db, dataDir });
    let added = 0;
    let there = 0;
    for (const r of rows) {
      if (calls.get(r.callId)) { there += 1; continue; }
      if (calls.addWeb(r)) added += 1;   // false: a call the owner deleted (calls_deleted), or a bad id
    }
    log(`added ${added} website call(s); ${there} already there; ${rows.length} webcall row(s) read`);
    return { added, there, read: rows.length };
  } finally {
    db.close();
  }
}

/** The dry run (Codex r1 C9): a read-only connection, so it never creates or migrates the database. */
function preview({ dbFile, rows, log }) {
  if (!fs.existsSync(dbFile)) {
    log(`would add ${rows.length} website call(s); no database at ${dbFile} yet; ${rows.length} webcall row(s) read`);
    return { added: rows.length, there: 0, read: rows.length };
  }
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const has = (name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
    const inCalls = has('calls') ? db.prepare('SELECT 1 FROM calls WHERE call_id = ?') : null;
    const inDeleted = has('calls_deleted') ? db.prepare('SELECT 1 FROM calls_deleted WHERE call_id = ?') : null;
    let added = 0;
    let there = 0;
    for (const r of rows) {
      if (inCalls?.get(r.callId)) there += 1;
      else if (!inDeleted?.get(r.callId)) added += 1;
    }
    log(`would add ${added} website call(s); ${there} already there; ${rows.length} webcall row(s) read`);
    return { added, there, read: rows.length };
  } finally {
    db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const argv = process.argv.slice(2);
  let dataDir = process.env.BONA_DATA ?? path.join(os.homedir(), 'bona-data');
  let apply = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--apply') apply = true;
    else if (argv[i] === '--data' && argv[i + 1]) { dataDir = argv[i + 1]; i += 1; }
    else { console.error(`unknown argument: ${argv[i]}`); process.exit(2); }
  }
  backfill({ dataDir, apply });
}
