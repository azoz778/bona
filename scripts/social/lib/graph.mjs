// Instagram Graph API client shared by scripts/instagram-post.mjs (the hand-driven CLI) and
// scripts/social/publish.mjs (the unattended timer). Node 22+, zero dependencies.
//
// Everything that talks to graph.facebook.com lives here so the two callers cannot drift:
// the request wrapper, the container-create → poll → publish flow, the error-code hints,
// and the caption / image-URL checks. Nothing in this file reads process.argv or exits the
// process — errors are thrown as GraphError and the caller decides what to do with them.
//
// Constraints the API enforces (and this file checks up front where it can):
//   image URLs   public HTTPS, JPEG only (PNG/WebP are rejected with code 9004 / 2207xxx),
//                ≤ 8 MB, aspect 4:5 – 1.91:1
//   carousels    2–10 items
//   captions     ≤ 2,200 characters, ≤ 30 hashtags
//   quota        25 published posts per rolling 24 h (GET /{ig-id}/content_publishing_limit)

/** Newest version per https://developers.facebook.com/docs/graph-api/changelog on 2026-09-09 (v26.0, 2026-07-29). GRAPH_VERSION overrides. */
export const DEFAULT_GRAPH_VERSION = 'v26.0';
export const CAPTION_MAX_CHARS = 2200;
export const CAPTION_MAX_HASHTAGS = 30;
export const CAROUSEL_MIN = 2;
export const CAROUSEL_MAX = 10;
export const PUBLISH_QUOTA_PER_DAY = 25;

/** Human hints keyed by Graph error code / subcode. Shown after the raw error. */
export const HINTS = {
  190: 'Access token invalid/expired. Generate a new long-lived Page token (Business Settings → System Users → Generate token) and re-export META_ACCESS_TOKEN.',
  100: 'Invalid parameter. Check the IG_BUSINESS_ID, that image_url is a public JPEG, and that the caption is under 2,200 characters.',
  10: 'Permission denied. The token needs instagram_basic + instagram_content_publish (+ pages_read_engagement) and the app must be live or the user a tester.',
  200: 'Permission denied for this Page/IG account. Confirm the Instagram account is a Business account linked to the Page in Meta Business Suite.',
  9004: 'Instagram could not fetch the image URL. It must be publicly reachable over HTTPS, JPEG, ≤ 8 MB, no redirects to login.',
  9007: 'Media container still processing — retry publish in a few seconds.',
  36000: 'Caption too long (max 2,200 characters).',
  36001: 'Too many hashtags (max 30).',
  36003: 'Aspect ratio out of range (allowed 4:5 to 1.91:1).',
  2207050: 'The Instagram account is not eligible for content publishing (must be Business/Creator and linked to a Facebook Page).',
  2207051: 'Application request limit reached (25 posts / 24 h).',
  4: 'Application request limit reached — wait for the window to roll over before calling again.',
  17: 'User request limit reached — wait for the window to roll over before calling again.',
  32: 'Page request limit reached — wait for the window to roll over before calling again.',
  613: 'Custom rate limit hit — wait before calling again.',
};

/** Error codes that mean "no call will succeed until a human fixes the token/permissions". */
export const AUTH_ERROR_CODES = new Set([190, 10, 200]);
/** Codes / subcodes that mean "stop calling for a while" — nothing is wrong with the post. */
export const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);
export const RATE_LIMIT_SUBCODES = new Set([2207051]);

export class GraphError extends Error {
  constructor(message, meta = {}) {
    super(message);
    this.name = 'GraphError';
    Object.assign(this, meta);
  }
  /** Message plus the hint line, the way the CLI prints it. */
  get detail() { return this.hint ? `${this.message}\nhint: ${this.hint}` : this.message; }
  get isAuth() { return AUTH_ERROR_CODES.has(Number(this.code)); }
  get isRateLimit() { return RATE_LIMIT_CODES.has(Number(this.code)) || RATE_LIMIT_SUBCODES.has(Number(this.subcode)); }
  /** Nothing is wrong with the post itself: the network, a 5xx, a timeout, a rate limit. Retry later, do not count it against the entry. */
  get isTransient() { return Boolean(this.network || this.timeout || this.isRateLimit || (Number(this.status) >= 500)); }
  /** No further call in this run can do any good: auth (fix the token) or a rate limit (wait). */
  get shouldStop() { return this.isAuth || this.isRateLimit; }
}

/** Hashtags the way Instagram counts them: a '#' at the start or after whitespace. */
export function countHashtags(text) {
  return (String(text ?? '').match(/(^|\s)#[^\s#]+/g) || []).length;
}

/**
 * Normalise a caption (CRLF → LF, trim) and list every reason the API would reject it.
 * Returns { text, chars, hashtags, problems }; an empty `problems` means publishable.
 */
export function checkCaption(raw) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  const problems = [];
  if (!text) problems.push('caption is empty');
  if (text.length > CAPTION_MAX_CHARS) problems.push(`caption is ${text.length} chars (max ${CAPTION_MAX_CHARS.toLocaleString('en-US')})`);
  const hashtags = countHashtags(text);
  if (hashtags > CAPTION_MAX_HASHTAGS) problems.push(`caption has ${hashtags} hashtags (max ${CAPTION_MAX_HASHTAGS})`);
  return { text, chars: text.length, hashtags, problems };
}

/**
 * Static checks on an image URL (no network): parses, https, and whether the path ends in
 * .jpg/.jpeg. A non-JPEG extension is a `warning`, not a problem — the caller decides
 * whether to look for a JPEG twin (publish.mjs) or just warn (the CLI).
 */
export function checkImageUrl(u) {
  const problems = [];
  let parsed = null;
  try { parsed = new URL(String(u)); } catch { return { url: u, https: false, jpegExt: false, problems: [`not a URL: ${u}`], warning: null }; }
  const https = parsed.protocol === 'https:';
  if (!https) problems.push(`image URL must be https: ${u}`);
  const jpegExt = /\.jpe?g$/i.test(parsed.pathname);
  const warning = jpegExt ? null : `${u} is not a .jpg — Instagram rejects PNG/WebP containers`;
  return { url: String(u), https, jpegExt, problems, warning };
}

/**
 * Build a client bound to one account.
 *   token, igId      credentials (both may be missing in dry-run; they are masked in output)
 *   dryRun           print every request instead of sending it; fake ids come back
 *   fetch, sleep     injectable for tests
 *   log(line)        where dry-run request lines and step messages go
 *   progress(text)   container-poll progress (defaults to a \r line on stdout)
 *   pollMs           container poll interval for single images / stories (3 s);
 *   carouselPollMs   for carousel items and the carousel parent (5 s — more containers per
 *                    post, and Instagram takes longer over them); pollMax polls per container
 *   reelPollMs       for a reel container (10 s, up to reelPollMax = 60 polls: video takes longer);
 *   now              the clock of the processing deadline (injectable for tests)
 *   uploadTimeoutMs  for the one resumable upload request of a reel's bytes (10 min)
 */
export function createGraph({
  token, igId, version = process.env.GRAPH_VERSION || DEFAULT_GRAPH_VERSION, dryRun = false,
  fetch: fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now,
  log = console.log, progress = (s) => process.stdout.write(s),
  timeoutMs = 30_000, pollMs = 3_000, carouselPollMs = 5_000, pollMax = 40,
  reelPollMs = 10_000, reelPollMax = 60, uploadTimeoutMs = 10 * 60_000,
} = {}) {
  const api = `https://graph.facebook.com/${version}`;
  const id = igId || '<IG_BUSINESS_ID>';
  // Never even a prefix: a dry-run line lands in the journal like any other.
  const masked = token ? '<token>' : '<META_ACCESS_TOKEN>';
  const fakeId = () => `dry_${Math.random().toString(36).slice(2, 8)}`;

  async function call(method, pathname, params = {}) {
    const url = new URL(`${api}/${pathname}`);
    if (dryRun) {
      const shown = new URLSearchParams({ ...params, access_token: masked }).toString();
      log(method === 'GET' ? `[dry-run] GET ${url}?${shown}` : `[dry-run] POST ${url}\n           ${shown}`);
      return { id: fakeId(), status_code: 'FINISHED', data: [], username: 'bonarealestatesa', permalink: '(dry-run)' };
    }
    const body = new URLSearchParams({ ...params, access_token: token || '' });
    let res;
    try {
      res = method === 'GET'
        ? await fetchImpl(`${url}?${body}`, { signal: AbortSignal.timeout(timeoutMs) })
        : await fetchImpl(url, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new GraphError(`${method} /${pathname} → network error: ${e?.message || e}`, { method, path: pathname, network: true });
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.error) {
      const e = json.error || {};
      const hint = HINTS[e.error_subcode] || HINTS[e.code] || '';
      throw new GraphError(
        `${method} /${pathname} → HTTP ${res.status} ${e.type || ''} code=${e.code ?? '?'} subcode=${e.error_subcode ?? '-'}: ${e.message || res.statusText}${e.error_user_msg ? ` — ${e.error_user_msg}` : ''}`,
        { method, path: pathname, status: res.status, code: e.code, subcode: e.error_subcode, hint, fbtrace: e.fbtrace_id },
      );
    }
    return json;
  }

  /** One status read of a media container: { statusCode: 'IN_PROGRESS'|'FINISHED'|'PUBLISHED'|'ERROR'|'EXPIRED', status }. */
  async function containerStatus(cid) {
    const r = await call('GET', cid, { fields: 'status_code,status' });
    return { statusCode: r.status_code ?? null, status: r.status ?? '' };
  }

  /** Poll a media container until FINISHED. Throws on ERROR/EXPIRED or after pollMax (or `polls`) polls. */
  async function waitForContainer(cid, label = 'container', { pollMs: every = pollMs, polls = pollMax } = {}) {
    const started = now(), limitMs = polls * every;
    // Two limits: `polls` polls, and an absolute deadline of polls*every (slow status requests count against it too).
    for (let i = 0; i < polls && now() - started < limitMs; i++) {
      const r = await containerStatus(cid);
      if (r.statusCode === 'FINISHED') return r;
      if (r.statusCode === 'ERROR' || r.statusCode === 'EXPIRED') throw new GraphError(`${label} ${cid} ${r.statusCode}: ${r.status || ''}`, { container: cid, statusCode: r.statusCode });
      if (dryRun) return r;
      progress(`  ${label} ${cid} ${r.statusCode} (${Math.round((now() - started) / 1000)}s)\r`);
      await sleep(every);
    }
    throw new GraphError(`${label} ${cid} did not finish processing within ${Math.round(limitMs / 60_000)} minutes`, { container: cid, timeout: true });
  }

  /**
   * media_publish + best-effort permalink. The post is live once media_publish returns — and
   * may be live even if it throws (a timeout, a 5xx after the write): the caller must treat
   * an error from here as "unknown", record the container id, and reconcile with
   * containerStatus() before ever re-posting. Never retry this blind.
   */
  async function publishContainer(creationId) {
    const p = await call('POST', `${id}/media_publish`, { creation_id: creationId });
    let permalink = '(dry-run)';
    if (!dryRun) {
      try { permalink = (await call('GET', p.id, { fields: 'permalink' })).permalink || '(permalink unavailable)'; }
      catch (e) { permalink = `(permalink lookup failed: ${e.message}; media is published)`; }
    }
    return { mediaId: p.id, permalink, containerId: creationId };
  }

  // The publish flows are: create the container(s) → wait until FINISHED →
  // `beforePublish(containerId)` (the unattended publisher writes its in-flight ledger line
  // here, so a crash after media_publish can be reconciled instead of re-posted) →
  // media_publish. `onStep` receives the progress lines the CLI prints.
  const noop = () => {};

  /** Single-image feed post. */
  async function publishImage({ imageUrl, caption, altText, onStep = noop, beforePublish = noop }) {
    const params = { image_url: imageUrl, caption };
    if (altText) params.alt_text = altText;
    onStep('1/3 creating media container…');
    const c = await call('POST', `${id}/media`, params);
    onStep(`2/3 waiting for container ${c.id}…`);
    await waitForContainer(c.id);
    await beforePublish(c.id);
    onStep('3/3 publishing…');
    return publishContainer(c.id);
  }

  /** Carousel of 2–10 images: one child container each, then the parent, then publish. Children and the parent are polled every carouselPollMs. */
  async function publishCarousel({ imageUrls, caption, onStep = noop, beforePublish = noop }) {
    if (imageUrls.length < CAROUSEL_MIN || imageUrls.length > CAROUSEL_MAX) throw new GraphError(`carousel needs ${CAROUSEL_MIN}–${CAROUSEL_MAX} images (got ${imageUrls.length})`, { local: true });
    const children = [];
    for (const [i, u] of imageUrls.entries()) {
      onStep(`item ${i + 1}/${imageUrls.length}: creating container…`);
      const c = await call('POST', `${id}/media`, { image_url: u, is_carousel_item: 'true' });
      await waitForContainer(c.id, `item ${i + 1}`, { pollMs: carouselPollMs });
      children.push(c.id);
    }
    onStep('creating carousel container…');
    const car = await call('POST', `${id}/media`, { media_type: 'CAROUSEL', children: children.join(','), caption });
    await waitForContainer(car.id, 'carousel', { pollMs: carouselPollMs });
    await beforePublish(car.id);
    onStep('publishing…');
    return publishContainer(car.id);
  }

  /** Image story (media_type=STORIES). Stories carry no caption on the API side. */
  async function publishStory({ imageUrl, onStep = noop, beforePublish = noop }) {
    onStep('1/3 creating story container…');
    const c = await call('POST', `${id}/media`, { image_url: imageUrl, media_type: 'STORIES' });
    onStep(`2/3 waiting for container ${c.id}…`);
    await waitForContainer(c.id, 'story');
    await beforePublish(c.id);
    onStep('3/3 publishing…');
    return publishContainer(c.id);
  }

  /**
   * Reel from local video bytes (PR-3b): a REELS container with upload_type=resumable, the bytes in ONE
   * request to rupload.facebook.com (the token goes only in its Authorization header: never in a URL, a
   * log line or an error), a wait until FINISHED, then `beforePublish(containerId)` and media_publish.
   * Nothing is visible on Instagram before media_publish: a failure up to beforePublish leaves at most an
   * unpublished container, which Instagram drops by itself after 24 h.
   * `is_ai_generated` is Meta's own AI label: every video this repository posts has an AI voice. A refusal of the
   * field fails the container, so nothing is ever posted without it.
   */
  async function publishReel({ bytes, caption, shareToFeed = true, onStep = noop, beforePublish = noop }) {
    if (!bytes?.length) throw new GraphError('reel has no video bytes', { local: true });
    onStep('1/4 creating reel container…');
    const c = await call('POST', `${id}/media`, { media_type: 'REELS', upload_type: 'resumable', caption, share_to_feed: shareToFeed ? 'true' : 'false', is_ai_generated: 'true' });
    onStep(`2/4 uploading ${bytes.length} bytes to container ${c.id}…`);
    await uploadReel(c.id, bytes);
    onStep(`3/4 waiting for container ${c.id}…`);
    await waitForContainer(c.id, 'reel', { pollMs: reelPollMs, polls: reelPollMax });
    await beforePublish(c.id);
    onStep('4/4 publishing…');
    return publishContainer(c.id);
  }

  /** The resumable upload of a reel container's bytes (offset 0, the whole file). Throws GraphError unless it answers success. */
  async function uploadReel(cid, bytes) {
    const url = `https://rupload.facebook.com/ig-api-upload/${version}/${encodeURIComponent(cid)}`;
    if (dryRun) { log(`[dry-run] POST ${url} (Authorization: OAuth ${masked}; ${bytes.length} bytes)`); return; }
    // The token travels in a header here, so an answer that echoes it must not carry it into an error.
    const clean = s => (token ? String(s).split(token).join('<token>') : String(s));
    let res;
    try {
      res = await fetchImpl(url, { method: 'POST', headers: { Authorization: `OAuth ${token || ''}`, offset: '0', file_size: String(bytes.length) },
        body: bytes, signal: AbortSignal.timeout(uploadTimeoutMs) });
    } catch (e) {
      throw new GraphError(clean(`POST rupload /${cid} → network error: ${e?.message || e}`), { method: 'POST', path: `rupload/${cid}`, network: true });
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success !== true) {
      const e = json.debug_info || json.error || {};
      // Scrub the token first, then cut: a cut first could leave a token's prefix that the scrub no longer recognises.
      throw new GraphError(`POST rupload /${cid} → HTTP ${res.status}: ${clean(String(e.message || e.type || res.statusText || 'no success')).slice(0, 300)}`,
        { method: 'POST', path: `rupload/${cid}`, status: res.status, code: e.code });
    }
  }

  /** Rolling 24 h publishing quota. quotaUsage is the number already used out of quotaTotal. */
  async function publishingLimit() {
    const r = await call('GET', `${id}/content_publishing_limit`, { fields: 'quota_usage,config' });
    const row = r.data?.[0] || {};
    return { quotaUsage: Number(row.quota_usage ?? 0), quotaTotal: Number(row.config?.quota_total ?? PUBLISH_QUOTA_PER_DAY), quotaDurationSec: Number(row.config?.quota_duration ?? 86_400) };
  }

  const me = (fields = 'id,username,name,followers_count,follows_count,media_count,profile_picture_url,website') => call('GET', id, { fields });
  const listMedia = (limit = 25) => call('GET', `${id}/media`, { fields: 'id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count', limit: String(limit) });

  return { api, igId: id, dryRun, call, containerStatus, waitForContainer, publishContainer, publishImage, publishCarousel, publishStory, publishReel, uploadReel, publishingLimit, me, listMedia };
}
