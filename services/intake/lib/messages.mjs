// Every string the bot sends back into the WhatsApp group. Short, factual, one screen on a
// phone. Kept pure so the tests can assert on them.
import { ROOMS } from '../../../scripts/curate/rooms.mjs';

export const ANNOUNCE = [
  '*Bona intake connected.*',
  '',
  'Send a property brochure PDF here and it goes on the website — the brochure itself comes',
  'back out under Bona branding, on the listing page as *Download brochure*.',
  'Caption hints: `rent` · `off-plan` · `SAR 4,500,000` · `#test` (dry run) · `#nobrochure` (no PDF on the page) · `#hidden`',
  '',
  'Send `help` for the commands.',
].join('\n');

/** One reply per pause and group, when the owner sends something while intake is paused on the dashboard. */
export const INTAKE_PAUSED = '⏸️ Intake is paused on the dashboard. What you send now is kept and handled when it is switched back on.';

export const READING = 'Reading the brochure…';
export const READING_VIDEO = 'Adding the video…';

const commandsFor = (id) => `Reply \`remove ${id}\` / \`hero ${id} 4\` / \`price ${id} 4500000\` / \`sold ${id}\``;

const priceText = (p) => {
  if (p.onRequest || !p.amount) return 'Price on request';
  const sakani = typeof p.subsidisedAmount === 'number' && p.subsidisedAmount > 0
    ? ` · Sakani ${p.currency} ${Number(p.subsidisedAmount).toLocaleString('en-US')}`
    : '';
  return `${p.currency} ${Number(p.amount).toLocaleString('en-US')}${p.period ? ` / ${p.period}` : ''}${p.from ? ' (from)' : ''}${sakani}`;
};

/**
 * Every warning, in the order the reply shows them (r6 #8): it shows only the first 3, so the price warnings come
 * first (the headline, Sakani and unit-model prices), then the one floor-plan line, then the rest (the model's
 * flags, the money-text drops, the map, the photos …), each group in the order it was pushed. The pipeline names
 * the first two groups in `report.warningPriority` (pipeline.mjs rankedWarning).
 */
export function orderedWarnings(report) {
  const first = [report.warningPriority?.price ?? [], report.warningPriority?.plan ?? []];
  const rank = (w) => { const r = first.findIndex((group) => group.includes(w)); return r < 0 ? first.length : r; };
  // Array.prototype.sort is stable: the order within each group is kept.
  return (report.warnings || []).filter(Boolean).sort((a, b) => rank(a) - rank(b));
}

const coverOf = (listing) => {
  const room = listing._intake?.images?.[0]?.room;
  return room && ROOMS[room] ? ROOMS[room].en : 'first photo';
};

/**
 * Success reply, sent the moment the push lands — the owner does not wait three minutes for
 * a HEAD check to come back. The live check runs detached and only speaks up if the page is
 * STILL missing after BONA_LIVE_CHECK_MS (see `notLive`).
 */
export function published(report) {
  const l = report.listing;
  const lines = [
    `✅ *${l.title.en}*`,
    `Published — live in about 3 minutes: ${report.url}`,
    `${l.images.length} photos · cover: ${coverOf(l)} · ${priceText(l.price)}`,
  ];
  if (l.brochureUrl) {
    const mb = report.brochure?.bytes ? ` (${(report.brochure.bytes / 1048576).toFixed(1)} MB)` : '';
    const pages = report.brochure?.pages ? `, ${report.brochure.pages} pages` : '';
    lines.push(`📄 Bona brochure (English + Arabic${pages})${mb}: ${l.brochureUrl}`);
  }
  // The floor plans counted, never assumed: a brochure often prints the models without a plan for each.
  const models = Array.isArray(l.models) ? l.models : [];
  const plans = models.filter((m) => m?.floorPlan?.src).length;
  if (models.length) {
    lines.push(`🏢 ${models.length} unit model${models.length === 1 ? '' : 's'}${plans ? ` · ${plans} floor plan${plans === 1 ? '' : 's'}` : ''}`);
  }
  const checked = planCheckLine(report.planCheck);
  if (checked) lines.push(`🔎 ${checked}`);
  if (l.hidden) lines.push('_Hidden: it is in the repo but not on the site (`show ' + l.id + '` publishes it)._');
  const warn = orderedWarnings(report).slice(0, 3);
  if (warn.length) lines.push('', ...warn.map((w) => `⚠️ ${w}`));
  lines.push('', commandsFor(l.id));
  return lines.join('\n');
}

/** #test reply: everything the owner needs to judge it, nothing written. */
export function dryRunSummary(report) {
  const l = report.listingPreview;
  const lines = [
    '🧪 *Dry run* — nothing was published.',
    '',
    `*${l.title.en}*`,
    l.title.ar,
    `${l.type} · ${l.location.district.en}, ${l.location.city.en} · ${priceText(l.price)}`,
    `beds ${l.specs.beds ?? '—'} · baths ${l.specs.baths ?? '—'} · ${l.specs.areaSqm ?? '—'} sqm`,
    '',
    `${report.picks.length} photos would be published, cover: ${report.picks[0] ? (ROOMS[report.picks[0].room]?.en ?? report.picks[0].room) : '—'}`,
  ];
  const checked = planCheckLine(report.planCheck);
  if (checked) lines.push(`🔎 ${checked}`);
  if (report.blocked) lines.push('', `❌ It would NOT publish: ${report.blocked}`);
  const warn = orderedWarnings(report).slice(0, 3);
  if (warn.length) lines.push('', ...warn.map((w) => `⚠️ ${w}`));
  lines.push('', 'Send it again without `#test` to publish it.');
  return lines.join('\n');
}

/** What the group reads when the model refuses a file. The model's own reason is in the journal (pipeline.mjs modelRefused). */
export const NOT_A_BROCHURE = 'this is not a property brochure I can publish. The reason is in the bot\'s log: ask Claude.';
/** The refusals that are said in Arabic too, by their English reason. */
const REJECTED_AR = {
  [NOT_A_BROCHURE]: 'هذا الملف ليس بروشور عقار أستطيع نشره. السبب في سجل البوت: اسأل Claude.',
  'the PDF cannot be opened. Please send the file again.': 'لا يمكن فتح ملف PDF. من فضلك أرسل الملف مرة أخرى.',
};
export const rejected = (reason) => `✋ Not published — ${reason}${REJECTED_AR[reason] ? `\n✋ لم يُنشر — ${REJECTED_AR[reason]}` : ''}`;

/**
 * A document the intake cannot read. It only ever publishes from a PDF brochure, and
 * before this existed any other document type was dropped in silence — the owner had
 * no way to tell "cannot read this" from "the bot is down".
 */
function safeFileName(value) {
  // A filename is owner-controlled but still untrusted display text. Keep only its
  // basename, strip control/Markdown characters, collapse whitespace and cap it so
  // it cannot turn one refusal into a wall of text or alter Telegram formatting.
  const withoutUrls = String(value || '').replace(/https?:\/\/\S+/gi, '');
  const base = withoutUrls.split(/[\\/]/).pop() || 'that file';
  return base
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[*_~`\[\]()<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'that file';
}

export const unsupportedDocument = (fileName, mimetype = null) => {
  const name = safeFileName(fileName);
  const ext = /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]?.toLowerCase();
  const what = ext ? `a .${ext} file` : (mimetype ? `a ${String(mimetype).slice(0, 80)} file` : 'that file');
  return `✋ Not published — I can only read PDF brochures, and ${name} is ${what}.\n\nSend the brochure as a PDF and I'll publish it. (Photos and videos are added to a listing that already exists.)`;
};

/**
 * Deliberately says nothing about WHY: the detail is git/build/model output, which can quote
 * file contents and secrets. It goes to the journal, where only the owner can read it.
 */
export const failed = () => '⚠️ Something went wrong — nothing was published and the repo was left clean. The details are in the journal (`journalctl --user -u bona-intake -e`).';

/** A command that a restart cut in its push: the change may be on the site, or not. */
export const cutInPush = (text) => `⚠️ I restarted while I was publishing \`${text}\`, so it may already be done. Please check the listing in a few minutes, and send the command again only if nothing changed.`;

/**
 * A command that a restart cut cannot be checked yet (git or WhatsApp is away), or the chat cannot be read for a `remove`
 * that comes late. Sent once: in silence the owner sends it again. Also the answer to the same `hero` sent again meanwhile.
 */
export const commandWaits = (text) => [
  `⏳ \`${text}\` has to wait: I cannot check the listing yet. It is not lost: I will answer here. Please do not send it again.`,
  `⏳ الأمر \`${text}\` ينتظر: لا أستطيع التحقق من العقار بعد. لم يُفقد الأمر: سأرد هنا. من فضلك لا ترسله مرة أخرى.`,
].join('\n');

/** A `remove` read long after it was sent (the bot was off, or paused), with something newer for the listing behind it. */
export const lateRemove = (text) => [
  `⚠️ I was off when you sent \`${text}\`, and you sent something newer for this listing after it. So I did not remove it. Send the command again if you still want that.`,
  `⚠️ كنت متوقفًا عندما أرسلت \`${text}\`، ثم أرسلت شيئًا أحدث لهذا العقار، لذلك لم أحذفه. أرسل الأمر مرة أخرى إذا كنت لا تزال تريد حذفه.`,
].join('\n');

/** Follow-up, sent ONLY when the page is still missing long after the push. */
export const notLive = (url, minutes) => `⚠️ The page is still not answering ${minutes} minutes after the push: ${url}\nThe listing is committed — check the GitHub Pages deploy.`;
export const alreadyLive = (info) => `Already published: ${info.url}\n(${info.id})`;
export const notFound = (id) => `No listing called ${id}. Send \`status\` to see what is live.`;

/** `brochure <id>` — the Bona brochure was rebuilt from the listing and its files in the repo. */
export function brochureRebuilt(id, listing, brochure = {}) {
  const mb = brochure.bytes ? `${(brochure.bytes / 1048576).toFixed(1)} MB` : null;
  const shrunk = brochure.srcBytes && brochure.bytes && brochure.srcBytes > brochure.bytes * 1.05
    ? ` (from ${(brochure.srcBytes / 1048576).toFixed(1)} MB)` : '';
  const size = mb ? `${mb}${shrunk} · ${brochure.pages ?? '?'} pages` : '';
  return [
    `📄 Bona-branded brochure rebuilt — *${listing.title.en}* (${id})`,
    size,
    listing.brochureUrl || '',
    '',
    commandsFor(id),
  ].filter(Boolean).join('\n');
}
/**
 * `licence <id> <no> <expiry>` — the REGA advertisement licence is on the listing.
 *
 * The reply follows the VERB the owner typed (lib/commands.mjs sets `lang`): he asked in
 * Arabic with `ترخيص`, he is answered in Arabic. A REGA licence line is the part of the site a
 * Saudi regulator reads in Arabic. (The few other Arabic texts here stand under their English one.)
 */
export function licenceRecorded(id, licence, lang = 'en') {
  const ar = lang === 'ar';
  if (!licence?.adNumber) {
    return ar
      ? `✅ تم حذف رخصة الإعلان من ${id}. يظهر التعديل خلال ٣ دقائق تقريبًا.`
      : `✅ Licence cleared for ${id}. Live in ~3 min.`;
  }
  return ar
    ? `✅ تم تسجيل رخصة الإعلان لـ ${id}: ${licence.adNumber}، سارية حتى ${licence.adExpiry}. يظهر التعديل خلال ٣ دقائق تقريبًا.`
    : `✅ Licence recorded for ${id}: ${licence.adNumber}, valid until ${licence.adExpiry}. Live in ~3 min.`;
}

/** `wafi <id> <number>` — the off-plan project's Wafi licence. No expiry: Wafi numbers carry none. */
export function wafiRecorded(id, licence, lang = 'en') {
  const ar = lang === 'ar';
  if (!licence?.wafiNumber) {
    return ar
      ? `✅ تم حذف رخصة وافي من ${id}. يظهر التعديل خلال ٣ دقائق تقريبًا.`
      : `✅ Wafi licence cleared for ${id}. Live in ~3 min.`;
  }
  return ar
    ? `✅ تم تسجيل رخصة وافي لـ ${id}: ${licence.wafiNumber}. يظهر التعديل خلال ٣ دقائق تقريبًا.`
    : `✅ Wafi licence recorded for ${id}: ${licence.wafiNumber}. Live in ~3 min.`;
}

export const removed = (id, title) => `🗑️ Removed *${title}* (${id}). It comes off the site with the next deploy.`;
export const updated = (id, what, listing) => `✏️ ${what} — *${listing.title.en}* (${id})\n${commandsFor(id)}`;
/**
 * What the `price` command did, for updated(): the new price, and — when the listing's unit models
 * carried prices — that the owner's figure took them off (edits.mjs setPrice `modelPricesCleared`);
 * and what happened to the brochure (edits.mjs setPriceWithBrochure `brochure`, Codex r1 #8).
 */
export function priceChange(price, { onRequest = false, modelPricesCleared = 0, brochure = null, id = '<id>' } = {}) {
  const head = onRequest ? 'Price on request' : `Price set to ${price.currency} ${price.amount.toLocaleString('en-US')}`;
  const models = modelPricesCleared > 0
    ? ` — ${modelPricesCleared} unit-model price${modelPricesCleared === 1 ? '' : 's'} removed; the table now shows On request`
    : '';
  const pdf = !brochure ? ''
    : brochure.rebuilt ? '\n📄 Brochure rebuilt with the new price'
      : brochure.removed ? `\n⚠️ The brochure could not be rebuilt, so it was taken off the listing (it showed the old price) — send \`brochure ${id}\` to try again`
        : '\n⚠️ The brochure could not be rebuilt (the reason is in the journal)';
  return `${head}${models}${pdf}`;
}

/** A clip with no id in its caption and no brochure near it in time — recognized, not silently dropped. */
export const videoNoId = () => '✋ Which listing is this video for? Send it right after its brochure, or caption it with the id, e.g. `video BONA-W001`.';
/** Two different listings were published from brochures equally close to the clip. */
export const videoAmbiguous = (ids) => `✋ Two brochures were sent just as close to this video — ${ids.join(' and ')}. Caption it with the one you mean, e.g. \`video ${ids[0]}\`.`;
/** The clip arrived while its brochure is still being published; it is parked, not lost. Sent once. */
export const videoWaiting = (fileName) => `🎬 Got the video — it will be added once *${String(fileName || 'the brochure').replace(/\n/g, ' ')}* is published.`;
export const videoTooLarge = (mb, limitMb) => `✋ The video is ${mb.toFixed(1)} MB — the limit is ${limitMb} MB.`;
/**
 * The clip was looked at frame by frame and still could not be placed. ONE line, naming the
 * listings it was compared against so the owner can just reply with the right id — never a
 * guess, because a walkthrough on the wrong property is worse than a question.
 */
export function videoUnsure(ids = []) {
  const shown = ids.slice(0, 3);
  const example = shown[0] || 'BONA-W001';
  return `✋ I watched the clip and still cannot tell which property it is${shown.length ? ` — the closest I have are ${shown.join(', ')}` : ''}. Caption it with the id, e.g. \`video ${example}\`, or send it right after its brochure.`;
}
/** ffmpeg could not get it under the cap even at 720p — nothing was committed. */
export const videoStillTooLarge = (mb, limitMb) => `✋ Even re-encoded, the video is ${mb.toFixed(1)} MB — the limit for what goes on the site is ${limitMb} MB. Send a shorter clip.`;
/** ffmpeg refused the file outright (not a video, or a container it cannot read). */
export const videoUnreadable = () => '✋ That video could not be re-encoded — the reason is in the journal. Try sending it again, or as MP4.';
/** The identical clip is already on the listing (a re-send, or a replay after a crash) — nothing was committed. */
export const videoAlreadyOn = (id, listing, video = {}) => `🎬 That video is already on *${listing.title.en}* (${id})${video.n ? ` as video ${video.n}` : ''} — nothing to add.`;

/**
 * The clip was downloaded and added to a listing — named by the owner (`video <id>`) or
 * matched to the brochure sent closest to it (`matched.deltaSec`).
 */
export function videoAdded(id, listing, video = {}, { matched = null } = {}) {
  const mb = video.bytes ? ` (${(video.bytes / 1048576).toFixed(1)} MB)` : '';
  const n = listing.videos?.length ?? 1;
  // How it was placed, in the owner's terms: the brochure it came with, or the clip itself.
  const how = matched?.by === 'content' && matched.confidence != null
    ? `Recognised from the video itself — ${Math.round(matched.confidence * 100)}% sure it is this property.`
    : (matched?.deltaSec != null ? `Matched to the brochure sent within ${Math.round(matched.deltaSec)} s of it.` : null);
  return [
    `🎬 Video added${mb} — *${listing.title.en}* (${id})`,
    how,
    `${n} video${n === 1 ? '' : 's'} on this listing now.`,
    '',
    commandsFor(id),
  ].filter((line) => line !== null).join('\n');
}

/**
 * WHEN the last error was, never what it said: that can quote a brochure, a model or git (bona.u14.sec.1), and everybody
 * in the group reads the answer to `status`. Riyadh time.
 */
function lastErrorLines(at) {
  const time = new Date(at ?? NaN);
  const when = (locale, month) => {
    if (Number.isNaN(time.getTime())) return '';
    const part = Object.fromEntries(new Intl.DateTimeFormat(`${locale}-u-ca-gregory-nu-latn`, {
      timeZone: 'Asia/Riyadh', day: 'numeric', month, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(time).map((p) => [p.type, p.value]));
    return `: ${part.day} ${part.month} ${part.hour}:${part.minute}`;
  };
  return [
    `Last error${when('en-US', 'short')}. The details are in the bot's log: ask Claude.`,
    `آخر خطأ${when('ar', 'long')}. التفاصيل في سجل البوت: اسأل Claude.`,
  ];
}

export function statusReport({ listings, groups, lastError, queueLength }) {
  const lines = ['*Bona intake*', `Watching ${groups.length} group${groups.length === 1 ? '' : 's'}${queueLength ? `, ${queueLength} in the queue` : ''}.`];
  if (!listings.length) lines.push('No listings published from WhatsApp yet.');
  else {
    lines.push('', ...listings.map((l) => `${l.id} · ${l.title.en}${l.hidden ? ' _(hidden)_' : ''}${l.status !== 'available' ? ` _(${l.status})_` : ''}`));
  }
  if (lastError) lines.push('', ...lastErrorLines(lastError.at));
  return lines.join('\n');
}

/**
 * The brochure line of the `run-once --enrich` report (r3 #11). A run whose build failed is committed only when
 * the listing had no brochure (r2 #8: over an old one nothing is committed), so it has none now.
 */
export function enrichBrochureLine(report) {
  const b = report?.brochure;
  if (b?.ok) return 'rebuilt';
  if (b?.skipped) return 'skipped (#nobrochure)';
  return report?.enrich?.hadBrochure
    ? 'NOT rebuilt — nothing was committed over the old one'
    : 'NOT built — the listing has no brochure (the reason is in the warnings above)';
}

/**
 * The floor-plan contact check in one line (r4): "8 floor plans · 0 left out by the contact check", and how many
 * could not be checked. null when the run had no plan to check.
 */
export function planCheckLine(planCheck) {
  if (!planCheck || !(planCheck.plans > 0)) return null;
  const n = planCheck.plans;
  const unchecked = planCheck.unchecked?.length ?? 0;
  return `${n} floor plan${n === 1 ? '' : 's'} · ${planCheck.leftOut?.length ?? 0} left out by the contact check`
    + `${unchecked ? ` · ${unchecked} not checked — try again later` : ''}`;
}
