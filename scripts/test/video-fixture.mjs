// Fixtures for the video publishing tests (video-publish.test.mjs, video-followups.test.mjs): a small
// repository root with its own video policy, two lint-clean scripts that cite no source, an approvals
// register, approved MP4 bytes and a data directory. Nothing here reads listings or the network.
// Scratch lives under the home directory (/tmp is RAM on the dev PC, and approve-video refuses it);
// each test file removes its own folder when it ends.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from '../social/lib/fonts.mjs';
import { captionSha256, composeCaption, loadPolicy, scriptSha256 } from '../social/lib/video-script.mjs';
import { buildApproval, fileSha256 } from '../social/lib/video-approval.mjs';

export const COMMITTED_POLICY = loadPolicy(REPO_ROOT);
export const scratchRoot = name => path.join(os.homedir(), '.cache', `bona-${name}-${process.pid}`);

/** A lint-clean buyer-answer script that cites no source (no digit, URL or authority name anywhere). */
export function fixtureScript(id, title) {
  return {
    version: 1, id, kind: 'buyer-answer', listingId: null,
    title: { ar: title, en: `Fixture ${id}` },
    voice: { engine: 'elevenlabs', voiceId: COMMITTED_POLICY.tts.voiceId, model: COMMITTED_POLICY.tts.model },
    lines: [
      { ar: 'قبل أن تشتري، حدّد الحي والمسار اليومي.', en: 'Before you buy, settle the district and your daily route.' },
      { ar: 'عاين العقار أكثر من مرة وفي أوقات مختلفة.', en: 'Visit the property more than once, at different times.' },
      { ar: 'لأي سؤال، راسلنا على واتساب.', en: 'Any question? Message us on WhatsApp.' },
    ],
    background: [{ kind: 'brand', palette: 'north' }],
    caption: { ar: `${title}: حدّد الحي وعاين أكثر من مرة قبل أن تقرر.`, en: 'Settle the district and visit more than once before you decide.', hashtags: ['#بونا', '#عقارات_جدة', '#نصائح_عقارية'] },
  };
}
export const ONE = fixtureScript('v-fixture-one', 'سؤال المشتري الأول');
export const TWO = fixtureScript('v-fixture-two', 'سؤال المشتري الثاني');

/**
 * A repository root + data directory. `video` overrides the video policy (days, autoPublish …), `property`
 * the property policy (TikTok reads it); both default to the owner's 2026-12-08 cadence.
 */
export function repoFixture(base, { video = {}, property = {} } = {}) {
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'repo-'));
  const root = path.join(dir, 'repo'), data = path.join(dir, 'data');
  const w = (rel, obj) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), typeof obj === 'string' ? obj : `${JSON.stringify(obj, null, 2)}\n`); };
  w('marketing/video/policy.json', { ...COMMITTED_POLICY, days: ['mon', 'wed', 'sat'], channels: ['instagram', 'facebook', 'tiktok'], autoPublish: ['facebook', 'tiktok'], ...video });
  for (const s of [ONE, TWO]) w(`marketing/video/scripts/${s.id}.json`, s);
  w('marketing/video/approvals.json', {});
  w('marketing/daily/property-policy.json', { version: 1, mode: 'property-photography', time: '20:30', timezone: 'Asia/Riyadh', days: ['sun', 'tue', 'thu'], repeatDays: 14,
    catalogueUrl: 'https://bona-real-estate.com/social-catalogue.json', channels: ['instagram', 'facebook'], countries: ['SA'], categories: ['buy', 'rent', 'off-plan'],
    renders: 'off-plan-only', reviewValidDays: 90, adLicence: { requirement: 'waived', by: 'owner', on: '2026-10-05' }, ...property });
  w('marketing/daily/property-reviews.json', {});
  w('marketing/daily/content.json', []);
  const approvedDir = path.join(data, 'video', 'approved');
  return { dir, root, data, approvedDir, env: { BONA_DATA: data } };
}

/** Approve `script` in the fixture: its MP4 bytes go to <data>/video/approved/<sha>.mp4 and the record (built by buildApproval) into approvals.json. */
export function approveFixture(fx, script, { reviewedAt = '2026-12-10T08:00:00Z', channels = ['instagram', 'facebook', 'tiktok'], bytes = Buffer.from(`mp4 bytes of ${script.id}`) } = {}) {
  const policy = loadPolicy(fx.root);
  fs.mkdirSync(fx.approvedDir, { recursive: true });
  const tmp = path.join(fx.approvedDir, `${script.id}.tmp`);
  fs.writeFileSync(tmp, bytes);
  const sha = fileSha256(tmp);
  const mp4 = path.join(fx.approvedDir, `${sha}.mp4`);
  fs.renameSync(tmp, mp4);
  const caption = composeCaption(script, policy);
  const render = {
    id: script.id, kind: script.kind,
    script: { sha256: scriptSha256(script) }, caption: { sha256: captionSha256(caption) },
    tts: { engine: 'elevenlabs', voiceName: 'Ali', voiceId: policy.tts.voiceId, model: policy.tts.model },
    audio: { sha256: 'a'.repeat(64) }, background: { sha256: ['b'.repeat(64)] },
    video: { sha256: sha, bytes: bytes.length, durationSec: 22.4 },
  };
  const record = buildApproval({ render, reviewer: 'Fixture owner (watched and listened)', now: reviewedAt, channels, policy });
  const file = path.join(fx.root, 'marketing/video/approvals.json');
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
  reg[script.id] = record;
  fs.writeFileSync(file, `${JSON.stringify(reg, null, 2)}\n`);
  return { record, mp4, sha, caption };
}
