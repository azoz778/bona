#!/usr/bin/env node
// Listing ad: one live listing -> a voiced 9:16 ad in two cuts (TikTok, Instagram Reels).
//
//   run-capped node scripts/social/make-ad.mjs --script marketing/video/ads/BONA-W022.json
//     [--cut tiktok|reels] [--out DIR] [--music FILE] [--key-file FILE] [--dry-run] [--no-check]
//   run-capped node scripts/social/make-ad.mjs --photos BONA-W022 [--out DIR]   (numbered photo sheet for picking shots)
//
// Steps: lint (facts only from the listing, see lib/ad-script.mjs) -> the listing's photos ->
// voice per line (ElevenLabs Ali through lib/tts.mjs, cached per text, so a re-render costs
// nothing) -> scene times from the voice -> HyperFrames project per cut -> layout check (safe
// zones) -> render -> loudness
// -14 LUFS -> frames + contact sheet -> caption.txt + render.json.
// It posts nothing and approves nothing: the owner watches the result first (docs/video-ads.md).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sharp } from './lib/brand.mjs';
import { FFMPEG, FFPROBE } from './lib/util.mjs';
import { REPO_ROOT } from './lib/fonts.mjs';
import { makeEngine, DEFAULT_KEY_FILE } from './lib/tts.mjs';
import { adLicence, developerLine, hashtagsFor, listingUrl, placeLabel, priceText, site } from './lib/listing.mjs';
import { assertNotRam } from './lib/video-approval.mjs';
import { AI_IMAGE_RE, CUTS, IMAGE_HOSTS, MAX_SECONDS, MIN_SECONDS, adScriptProblems, listingFor, localImagePath, priceParts, readAdScript, spoken } from './lib/ad-script.mjs';
import { loadListings } from './lib/listing.mjs';
import { projectFiles, timeline } from './lib/ad-hyperframes.mjs';

export const HYPERFRAMES = process.env.BONA_HYPERFRAMES_BIN || path.join(os.homedir(), '.local/share/bona-ad/node_modules/.bin/hyperframes');
export const GSAP_JS = process.env.BONA_GSAP_JS || path.join(os.homedir(), '.local/share/bona-ad/node_modules/gsap/dist/gsap.min.js');
const MAX_PHOTO_BYTES = 30 * 1024 * 1024;
const FONTS = ['Amiri-Bold.ttf', 'IBMPlexSansArabic-Medium.ttf', 'IBMPlexSansArabic-Regular.ttf', 'Montserrat-SemiBold.ttf'];
export const DISCLOSURE_AR = 'التعليق الصوتي مُولَّد آلياً.';
export const PRICE_NOTE_AR = 'الأسعار المعروضة هي الأسعار المطلوبة وقابلة للتغيير.';
export const OFFPLAN_NOTE_AR = 'مواعيد التسليم والمواصفات حسب المطوّر، وقد تكون الصور تصاميم تصوّرية.';
export const CTA_AR = 'تواصل معنا على واتساب';

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

/** The environment HyperFrames runs in: no telemetry, and no keys or tokens of ours. */
export function hyperframesEnv(env = process.env) {
  const e = { ...env, HYPERFRAMES_NO_TELEMETRY: '1', DO_NOT_TRACK: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1' };
  for (const k of Object.keys(e)) if (/ELEVENLABS|API_KEY|TOKEN|SECRET|PASSWORD/i.test(k)) delete e[k];
  return e;
}

function run(cmd, args, what, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.status !== 0) throw new Error(`${what} failed (exit ${r.status}): ${(r.stderr || r.stdout || '').trim().split('\n').slice(-6).join(' | ')}`);
  return r.stdout;
}

export function probeDuration(file, ffprobe = FFPROBE) {
  return Number(run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 'ffprobe').trim());
}

/** The advertiser and disclosure lines of the end card, from site.json and the listing. */
export function endLines(l) {
  const adv = site.advertiser;
  const fine = [`المُعلن: ${adv.name.ar} · رخصة فال ${adv.fal}`];
  const lic = adLicence(l);
  if (lic.basis === 'rega-ad-licence') fine.push(`رقم ترخيص الإعلان العقاري: ${lic.number}`);
  else if (lic.basis === 'developer-authorisation') fine.push(developerLine('ar'));
  fine.push(l.category === 'off-plan' ? `${PRICE_NOTE_AR} ${OFFPLAN_NOTE_AR}` : PRICE_NOTE_AR);
  fine.push(DISCLOSURE_AR);
  return { cta: CTA_AR, whatsapp: site.whatsapp.display, fine };
}

/** The post caption (Arabic). The AI-voice line is always last. Hashtags travel separately. */
export function captionFor(l) {
  const adv = site.advertiser;
  const hi = (l.highlights?.ar ?? []).slice(0, 3);
  const lic = adLicence(l);
  const lines = [
    l.title.ar,
    placeLabel(l, 'ar'),
    hi.length ? hi.join(' · ') : null,
    '',
    priceText(l, 'ar'),
    l.category === 'off-plan' ? OFFPLAN_NOTE_AR : null,
    `للتفاصيل والمعاينة على واتساب: ${site.whatsapp.display}`,
    listingUrl(l, 'ar'),
    '',
    `المُعلن: ${adv.name.ar} · رخصة فال ${adv.fal}`,
    lic.basis === 'rega-ad-licence' ? `رقم ترخيص الإعلان العقاري: ${lic.number}` : (lic.basis === 'developer-authorisation' ? developerLine('ar') : null),
    DISCLOSURE_AR,
  ];
  return lines.filter((x) => x !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function fetchPhoto(src, dest) {
  const u = new URL(src);
  if (u.protocol !== 'https:' || !IMAGE_HOSTS.includes(u.hostname)) throw new Error(`photo host not allowed: ${u.hostname}`);
  const res = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`photo download failed: HTTP ${res.status} ${src}`);
  if (Number(res.headers.get('content-length')) > MAX_PHOTO_BYTES) throw new Error(`photo over ${MAX_PHOTO_BYTES} bytes: ${src}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_PHOTO_BYTES) throw new Error(`photo over ${MAX_PHOTO_BYTES} bytes: ${src}`);
  fs.writeFileSync(`${dest}.part`, buf);
  fs.renameSync(`${dest}.part`, dest);
}

/** Copy or download listing image #n (1-based) to <out>/photos/pNN-<src hash>.jpg; returns { path, name, w, h }.
    The name carries the source's hash, so a listing whose photos change gets fresh files. */
async function photo(l, n, out) {
  const dir = path.join(out, 'photos');
  fs.mkdirSync(dir, { recursive: true });
  const src = l.images[n - 1].src;
  const dest = path.join(dir, `p${String(n).padStart(2, '0')}-${sha256(src).slice(0, 8)}.jpg`);
  if (!fs.existsSync(dest)) {
    // written under a temporary name, then renamed: a killed run never leaves a half photo under the real name
    const tmp = dest.replace(/\.jpg$/, `.part-${process.pid}.jpg`);
    const local = localImagePath(src);
    if (local) {
      // re-encode to a plain JPEG at 2560 px high at most (the 9:16 window needs 1920)
      await sharp(local).rotate().resize({ height: 2560, withoutEnlargement: true }).jpeg({ quality: 92 }).toFile(tmp);
    } else {
      await fetchPhoto(src, `${dest}.src`);
      await sharp(`${dest}.src`).rotate().resize({ height: 2560, withoutEnlargement: true }).jpeg({ quality: 92 }).toFile(tmp);
      fs.rmSync(`${dest}.src`, { force: true });
    }
    fs.renameSync(tmp, dest);
  }
  const m = await sharp(dest).metadata();
  return { path: dest, name: path.basename(dest), w: m.width, h: m.height };
}

/** Run `hyperframes check` on a project (static lint + runtime + layout, all safe zones). */
export function checkProject(proj) {
  const r = spawnSync(HYPERFRAMES, ['check', proj, '--json', '--no-craft', '--no-contrast', '--no-cache', '--samples', '12', '--budget', '240s', '--no-browser-gpu'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, cwd: proj, env: hyperframesEnv() });
  try { return JSON.parse(r.stdout); } catch { throw new Error(`hyperframes check gave no JSON (exit ${r.status}): ${(r.stderr || '').trim().split('\n').slice(-4).join(' | ')}`); }
}

/** Which check findings stop a render: any error, any text outside a safe zone, and a cut-short layout report. Pure. */
export function layoutProblems(report) {
  const blocking = [], notes = [];
  if (!report || typeof report !== 'object') return { blocking: ['no check report'], notes };
  // A crashed check prints { ok: false, error }: that is no check at all.
  if (report.error) blocking.push(`the check failed: ${String(report.error.message ?? report.error).slice(0, 160)}`);
  for (const [part, section] of Object.entries(report)) {
    if (section?.truncated) blocking.push(`${part}: the report stopped early (too many findings)`);
    for (const f of Array.isArray(section?.findings) ? section.findings : []) {
      const line = `${part}/${f.code}: ${f.selector ?? ''} ${f.text ? `"${String(f.text).slice(0, 40)}"` : ''} ${f.message ? `(${String(f.message).slice(0, 120)})` : ''}`.replace(/\s+/g, ' ').trim();
      if (f.severity === 'error' || f.code === 'outside_safe_zone') blocking.push(line); else notes.push(line);
    }
  }
  if (report.ok === false && !blocking.length) blocking.push('the check says not ok');
  return { blocking, notes };
}

function lock(out) {
  const file = path.join(out, 'render.lock');
  try {
    fs.writeFileSync(file, `${process.pid} ${new Date().toISOString()}\n`, { flag: 'wx' });
  } catch {
    throw new Error(`another render holds ${file} (${fs.readFileSync(file, 'utf8').trim()}); delete it by hand if that render is gone`);
  }
  return () => fs.rmSync(file, { force: true });
}

function hyperframesVersion() {
  try { return readJson(path.join(path.dirname(fs.realpathSync(HYPERFRAMES)), '..', 'package.json')).version ?? 'unknown'; } catch { return 'unknown'; }
}

/**
 * `--photos BONA-ID`: copy or download the listing's photos into <out>/photos and write a numbered contact
 * sheet, <out>/look/sheet-<HHMMSS>.jpg (a new name each time: image viewers cache by path). The numbers are
 * the 1-based `image` values of a script. Files made by AI tools are marked "AI" (the lint refuses them).
 */
export async function photoSheet(id, { out = null, listings = loadListings(), log = console.log } = {}) {
  const l = listings.find((x) => x.id === id);
  if (!l) throw new Error(`listing ${id} not found in src/data/listings.json`);
  const dir = path.resolve(out ?? path.join(os.homedir(), 'bona-data/video/ads', `ad-${id.toLowerCase()}`));
  assertNotRam(dir);
  const TW = 400, TH = 300, COLS = 5, PAD = 8;
  const tiles = [];
  for (let n = 1; n <= l.images.length; n++) {
    const p = await photo(l, n, dir);
    const ai = AI_IMAGE_RE.test(l.images[n - 1].src);
    const img = await sharp(p.path).resize(TW, TH, { fit: 'contain', background: '#e8e4dc' }).jpeg().toBuffer(); // whole photo: banners hide at the edges
    const label = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${TW}" height="${TH}">`
      + `<rect x="0" y="0" width="${ai ? 110 : 64}" height="44" fill="${ai ? '#b00020' : '#0f1214'}"/>`
      + `<text x="10" y="32" font-family="DejaVu Sans, sans-serif" font-size="28" font-weight="700" fill="#ffffff">${n}${ai ? ' AI' : ''}</text></svg>`);
    tiles.push(await sharp(img).composite([{ input: label, top: 0, left: 0 }]).jpeg().toBuffer());
    log(`${n}: ${l.images[n - 1].alt?.en ?? ''} (${p.w}x${p.h})${ai ? '  [made with an AI tool: the lint refuses it]' : ''}`);
  }
  const rows = Math.ceil(tiles.length / COLS);
  const sheet = sharp({ create: { width: COLS * (TW + PAD) + PAD, height: rows * (TH + PAD) + PAD, channels: 3, background: '#ffffff' } })
    .composite(tiles.map((t, i) => ({ input: t, left: PAD + (i % COLS) * (TW + PAD), top: PAD + Math.floor(i / COLS) * (TH + PAD) })));
  fs.mkdirSync(path.join(dir, 'look'), { recursive: true });
  const file = path.join(dir, 'look', `sheet-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.jpg`);
  await sheet.jpeg({ quality: 85 }).toFile(file);
  log(`sheet: ${file}`);
  return { file, dir, count: tiles.length };
}

function parseArgs(argv) {
  const a = { cut: null, out: null, music: null, keyFile: DEFAULT_KEY_FILE, dryRun: false, script: null, check: true, photos: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--script') a.script = argv[++i];
    else if (k === '--photos') a.photos = argv[++i];
    else if (k === '--cut') a.cut = argv[++i];
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--music') a.music = argv[++i];
    else if (k === '--key-file') a.keyFile = argv[++i];
    else if (k === '--dry-run') a.dryRun = true;
    else if (k === '--no-check') a.check = false;
    else throw new Error(`unknown argument ${k}`);
  }
  if (!a.script && !a.photos) throw new Error('--script (or --photos BONA-ID) is required');
  if (a.cut && !CUTS.includes(a.cut)) throw new Error(`--cut must be one of ${CUTS.join(', ')}`);
  return a;
}

export async function makeAd(argv, { engine = null, env = process.env, log = console.log } = {}) {
  const a = parseArgs(argv);
  if (a.photos) return photoSheet(a.photos, { out: a.out, log });
  const scriptFile = path.resolve(a.script);
  const scriptText = fs.readFileSync(scriptFile, 'utf8');
  const s = JSON.parse(scriptText);
  const l = listingFor(s);
  const problems = adScriptProblems(s, l);
  if (problems.length) throw new Error(`the ad script has problems:\n- ${problems.join('\n- ')}`);
  const style = readJson(path.join(REPO_ROOT, 'marketing/video/ad-style.json'));
  const lookId = s.look ?? style.defaultLook;
  const look = style.looks[lookId];
  if (!look || !look.colors) throw new Error(`look "${lookId}" is not built (see marketing/video/ad-style.json)`);
  const policy = readJson(path.join(REPO_ROOT, 'marketing/video/policy.json'));
  const cuts = a.cut ? [a.cut] : CUTS;
  const out = path.resolve(a.out ?? path.join(os.homedir(), 'bona-data/video/ads', s.id));
  assertNotRam(out);

  // voice texts (scene name -> spoken text), only for the scenes the cuts use
  const used = [...new Set(cuts.flatMap((c) => s.cuts[c]))];
  const texts = Object.fromEntries(used.map((n) => [n, spoken(s.scenes[n].say, l)]));
  texts.__cta = s.cta.say;
  if (a.dryRun) {
    log(`lint OK: ${s.id} (${l.id}), look ${lookId}, cuts ${cuts.join(' + ')}`);
    for (const [k, v] of Object.entries(texts)) log(`  ${k}: ${v}`);
    log(`  characters to voice (before cache): ${Object.values(texts).reduce((n, t) => n + [...t].length, 0)}`);
    return { dryRun: true };
  }

  fs.mkdirSync(out, { recursive: true });
  const unlock = lock(out);
  try {
    // ---- voice, one WAV per distinct text, cached by (voice, model, text)
    const voice = { engine: 'elevenlabs', voiceName: policy.tts.voiceName, voiceId: policy.tts.voiceId, model: policy.tts.model };
    let tts = null, sent = 0, synthesized = 0, cached = 0;
    const wav = {}, dur = {};
    fs.mkdirSync(path.join(out, 'lines'), { recursive: true });
    for (const [k, text] of Object.entries(texts)) {
      const key = sha256(`${voice.voiceId}\n${voice.model}\n${text}`).slice(0, 16);
      const f = path.join(out, 'lines', `${key}.wav`);
      if (fs.existsSync(f) && fs.statSync(f).size > 44) cached++;
      else {
        tts ??= makeEngine({ policy, voice, engine, env, keyFile: a.keyFile });
        const r = await tts.synth(text, f);
        synthesized++; sent += r?.characters ?? [...text].length;
      }
      // the look's voice tempo (the 10 Dec sample: 1.1x) and no silence at either end
      const tempo = look.voiceTempo ?? 1;
      const g = path.join(out, 'lines', `${key}.t${Math.round(tempo * 100)}.wav`);
      if (!fs.existsSync(g)) {
        const trim = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.04';
        run(FFMPEG, ['-y', '-v', 'error', '-i', f, '-af', `${trim},areverse,${trim},areverse${tempo !== 1 ? `,atempo=${tempo}` : ''}`, '-ar', '48000', '-ac', '1', `${g}.part.wav`], 'voice tempo');
        fs.renameSync(`${g}.part.wav`, g);
      }
      wav[k] = g; dur[k] = probeDuration(g);
    }

    const results = [];
    for (const cut of cuts) {
      const cdir = path.join(out, cut);
      const proj = path.join(cdir, 'project');
      fs.rmSync(proj, { recursive: true, force: true });
      for (const d of ['assets/photos', 'assets/fonts', 'assets/voice', 'compositions']) fs.mkdirSync(path.join(proj, d), { recursive: true });
      for (const f of FONTS) fs.copyFileSync(path.join(REPO_ROOT, 'scripts/social/fonts', f), path.join(proj, 'assets/fonts', f));
      fs.copyFileSync(path.join(REPO_ROOT, 'public/logo.svg'), path.join(proj, 'assets/logo.svg'));
      fs.copyFileSync(GSAP_JS, path.join(proj, 'assets/gsap.min.js'));

      const scenes = [];
      for (const name of s.cuts[cut]) {
        const sc = s.scenes[name];
        const shots = [];
        for (const sh of sc.shots) {
          const p = await photo(l, sh.image, out);
          fs.copyFileSync(p.path, path.join(proj, 'assets/photos', p.name));
          shots.push({ ...sh, file: `assets/photos/${p.name}`, w: p.w, h: p.h });
        }
        scenes.push({ name, type: sc.type, lines: sc.lines, shots });
      }
      const tl = timeline(scenes, dur, dur.__cta);
      if (tl.total < MIN_SECONDS || tl.total > MAX_SECONDS) throw new Error(`cut ${cut} is ${tl.total} s; it must be ${MIN_SECONDS}-${MAX_SECONDS} s (shorten or lengthen a line)`);
      const voiceClips = tl.scenes.map((sc) => ({ id: `v-${sc.name}`, src: wav[sc.name], at: sc.start + 0.25, dur: dur[sc.name] }));
      voiceClips.push({ id: 'v-cta', src: wav.__cta, at: tl.end.start + 0.6, dur: dur.__cta });
      for (const v of voiceClips) { v.file = `assets/voice/${path.basename(v.src)}`; fs.copyFileSync(v.src, path.join(proj, v.file)); }

      let music = null;
      const musicSrc = a.music ?? look.music?.file?.replace(/^~(?=\/)/, os.homedir());
      if (musicSrc) {
        if (!fs.existsSync(musicSrc)) throw new Error(`music file not found: ${musicSrc}`);
        const mfile = path.join(proj, 'assets/music.wav');
        const fadeAt = Math.max(0, tl.total - 1.6);
        run(FFMPEG, ['-y', '-v', 'error', '-i', musicSrc, '-t', String(tl.total), '-af', `afade=t=in:d=0.4,afade=t=out:st=${fadeAt}:d=1.6`, '-ar', '48000', '-ac', '2', mfile], 'music trim');
        music = { file: 'assets/music.wav', dur: probeDuration(mfile), volume: look.music?.volume ?? 0.14 };
      }

      const files = projectFiles({
        title: `Bona ad · ${l.id} · ${cut}`, tl, end: endLines(l), look, price: priceParts(l), voice: voiceClips, music,
      });
      for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(proj, f), body, 'utf8');

      // ---- layout gate: no text outside the TikTok / Reels / Shorts safe zones, no overlapping text
      let layout = null;
      if (a.check) {
        log(`checking ${cut} layout ...`);
        layout = layoutProblems(checkProject(proj));
        fs.writeFileSync(path.join(cdir, 'check.json'), `${JSON.stringify(layout, null, 2)}\n`);
        if (layout.blocking.length) throw new Error(`cut ${cut} fails the layout check:\n- ${layout.blocking.join('\n- ')}\n(see ${cdir}/check.json)`);
      }

      // ---- render, then loudness: HyperFrames mixes the tracks, ffmpeg sets -14 LUFS for the apps
      const raw = path.join(cdir, 'video.raw.mp4');
      const mp4 = path.join(cdir, 'video.mp4');
      log(`rendering ${cut} (${tl.total} s) ...`);
      run(HYPERFRAMES, ['render', proj, '-o', raw, '--crf', '19', '--max-bitrate', '9M', '--workers', '2', '--no-browser-gpu', '--quiet', '--no-best-effort'], `hyperframes render (${cut})`, { cwd: proj, env: hyperframesEnv() });
      run(FFMPEG, ['-y', '-v', 'error', '-i', raw, '-c:v', 'copy', '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', mp4], 'loudness');
      fs.rmSync(raw, { force: true });

      // ---- checks: size, length, codecs; frames at the middle of every scene and on the end card
      const info = JSON.parse(run(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration,size', '-of', 'json', mp4], 'ffprobe'));
      const v = info.streams.find((x) => x.codec_type === 'video');
      const au = info.streams.find((x) => x.codec_type === 'audio');
      const length = Number(info.format.duration);
      const checks = {
        size1080x1920: v?.width === 1080 && v?.height === 1920,
        h264: v?.codec_name === 'h264',
        audio: au?.codec_name === 'aac',
        length: Math.abs(length - tl.total) < 0.25,
      };
      const fdir = path.join(cdir, 'frames');
      fs.rmSync(fdir, { recursive: true, force: true });
      fs.mkdirSync(fdir);
      const at = [0, ...tl.scenes.map((sc) => sc.start + (sc.type === 'price' ? sc.dur - 0.4 : sc.dur * 0.55)), tl.end.start + Math.min(3.2, tl.end.dur - 0.2)];
      at.forEach((t, i) => run(FFMPEG, ['-y', '-v', 'error', '-ss', t.toFixed(2), '-i', mp4, '-frames:v', '1', path.join(fdir, `f${String(i).padStart(2, '0')}.png`)], 'frame'));
      run(FFMPEG, ['-y', '-v', 'error', '-pattern_type', 'glob', '-i', path.join(fdir, 'f*.png'), '-vf', `scale=270:480,tile=${at.length}x1:padding=8:color=white`, '-frames:v', '1', path.join(cdir, 'sheet.jpg')], 'contact sheet');

      const caption = captionFor(l);
      fs.writeFileSync(path.join(cdir, 'caption.txt'), `${caption}\n`, 'utf8');
      fs.writeFileSync(path.join(cdir, 'hashtags.txt'), `${hashtagsFor(l).join(' ')}\n`, 'utf8');
      const mp4Bytes = fs.readFileSync(mp4);
      const record = {
        version: 1, kind: 'listing-ad', id: s.id, cut, listingId: l.id, look: lookId,
        scriptSha256: sha256(scriptText), captionSha256: sha256(caption), mp4Sha256: sha256(mp4Bytes), mp4Bytes: mp4Bytes.length,
        seconds: length, scenes: tl.scenes.map((sc) => ({ name: sc.name, start: sc.start, dur: sc.dur, images: sc.shots.map((x) => x.image) })),
        end: tl.end, voice: { ...voice, lines: Object.fromEntries(Object.keys(texts).map((k) => [k, texts[k]])) },
        music: music ? { source: path.basename(musicSrc), volume: music.volume } : null,
        frames: at.map((t) => Number(t.toFixed(2))), checks, layoutCheck: layout ? { blocking: layout.blocking.length, notes: layout.notes.length } : 'skipped', renderedAt: new Date().toISOString(),
        tools: { hyperframes: hyperframesVersion() },
      };
      fs.writeFileSync(path.join(cdir, 'render.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
      const bad = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
      if (bad.length) throw new Error(`cut ${cut} failed checks: ${bad.join(', ')} (see ${cdir}/render.json)`);
      log(`${cut}: ${mp4} (${(mp4Bytes.length / 1e6).toFixed(1)} MB, ${length.toFixed(1)} s); frames ${cdir}/sheet.jpg`);
      results.push({ cut, mp4, sheet: path.join(cdir, 'sheet.jpg'), seconds: length, bytes: mp4Bytes.length });
    }
    const spend = { charactersSent: sent, linesSynthesized: synthesized, linesCached: cached };
    fs.appendFileSync(path.join(out, 'voice-spend.jsonl'), `${JSON.stringify({ ...spend, at: new Date().toISOString() })}\n`);
    log(`voice: ${synthesized} lines made (${sent} characters on the ElevenLabs plan), ${cached} from cache`);
    return { results, spend, out };
  } finally {
    unlock();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  makeAd(process.argv.slice(2)).catch((e) => { console.error(`make-ad: ${e.message}`); process.exit(1); });
}

