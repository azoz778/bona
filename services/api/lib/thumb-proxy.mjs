/**
 * The property picker's thumbnail proxy (design-bona.md §2.4): the page's CSP lets images load only from our own origin, and a
 * listing's thumbnail lives on another host, so the server fetches it and hands it on. The caller never names a URL: the route
 * gives the proxy the listing's OWN `images[0].thumb` from the inventory. Even so the fetch is boxed in, because that file is data:
 *   - https only, no user name, no port, and the host must be in a short fixed list (plus the site's own host from the config),
 *     compared whole: an IP address, `host@evil`, `evil.host` or a sub-domain is not in the list;
 *   - no redirect to another host (a redirect to the same host is followed, at most twice, through the same checks);
 *   - 5 s, at most 300 KB (the Content-Length and the bytes actually read), the type decided from the first bytes (jpeg, png, webp),
 *     never from the answer's header;
 *   - nothing of the member is passed on: no cookie, no authorisation, no referer, only a fixed Accept and User-Agent.
 * A good answer is kept in memory (80 items, one day); a failure is remembered for a minute so a broken thumbnail is not asked for
 * again on every scroll.
 *
 * Left open (accepted, the hosts are ours): the connection is not pinned to the address that was checked, so a DNS answer that changes
 * between the check and the connect is not caught. Pinning needs undici's dispatcher (not importable here without a dependency).
 */
import dns from 'node:dns';
import net from 'node:net';
import { absoluteUrl } from './inventory.mjs';

export const THUMB_HOSTS = Object.freeze(['tk-storage.azoz.uk', 'bona-real-estate.com', 'www.bona-real-estate.com']);
export const THUMB_MAX_BYTES = 300 * 1024;
export const THUMB_TIMEOUT_MS = 5_000;
export const THUMB_CACHE_ITEMS = 80;
export const THUMB_CACHE_MS = 24 * 3_600_000;
export const THUMB_FAIL_MS = 60_000;
const MAX_HOPS = 2;

/** `jpeg|png|webp` from the first bytes, or null. */
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG' && buf[4] === 0x0d && buf[5] === 0x0a) return 'image/png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** The 16 bytes of an IPv6 text (`::` and a trailing dotted IPv4 handled), or null. */
function ip6Bytes(text) {
  let t = String(text).split('%')[0].toLowerCase();
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(t);
  if (dotted) {
    const o = dotted[1].split('.').map(Number);
    if (o.some((n) => n > 255)) return null;
    t = t.slice(0, -dotted[1].length) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = t.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const groups = [...head, ...Array(Math.max(fill, 0)).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const out = Buffer.alloc(16);
  groups.forEach((g, i) => out.writeUInt16BE(parseInt(g, 16), i * 2));
  return out;
}

/**
 * True only for an address on the public internet: not loopback, link-local, private, CGNAT, documentation, multicast or unspecified
 * (IPv4, v4-mapped). IPv6: only global unicast (2000::/3), less its blocks that are not global or can lead elsewhere: 2001::/23 (Teredo,
 * benchmarking, ORCHID), 2001:db8::/32 and 3fff::/20 (documentation), 2002::/16 (6to4, which can embed any IPv4, 127.0.0.1 too).
 */
export function isPublicIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && ((b === 168) || (b === 0 && (c === 0 || c === 2)))) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (!net.isIPv6(ip)) return false;
  const v = ip6Bytes(ip);
  if (!v) return false;
  const zero = (from, to) => v.subarray(from, to).every((x) => x === 0);
  if (zero(0, 10) && v[10] === 0xff && v[11] === 0xff) return isPublicIp(`${v[12]}.${v[13]}.${v[14]}.${v[15]}`); // v4-mapped
  // Outside 2000::/3 nothing is global unicast: ::, ::1, v4-compatible, NAT64 (64:ff9b::/96, 64:ff9b:1::/48), 100::/64 (discard),
  // fc00::/7 (unique local), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast) and every block not handed out.
  if ((v[0] & 0xe0) !== 0x20) return false;
  if (v[0] === 0x20 && v[1] === 0x01 && v[2] < 0x02) return false; // 2001::/23: Teredo 2001::/32, benchmarking, ORCHID
  if (v[0] === 0x20 && v[1] === 0x01 && v[2] === 0x0d && v[3] === 0xb8) return false; // 2001:db8::/32 documentation
  if (v[0] === 0x20 && v[1] === 0x02) return false; // 2002::/16 6to4
  if (v[0] === 0x3f && v[1] === 0xff && v[2] < 0x10) return false; // 3fff::/20 documentation
  return true;
}

const dnsLookup = (host) => dns.promises.lookup(host, { all: true });

/** @param {{ fetchImpl?: typeof fetch, siteUrl?: string|null, now?: () => number, hosts?: string[], timeoutMs?: number, maxBytes?: number }} o */
export function createThumbProxy({ fetchImpl = globalThis.fetch, siteUrl = null, now = () => Date.now(), hosts = THUMB_HOSTS, timeoutMs = THUMB_TIMEOUT_MS, maxBytes = THUMB_MAX_BYTES, lookup = dnsLookup } = {}) {
  const allowed = new Set(hosts.map((h) => String(h).toLowerCase()));
  try {
    const site = new URL(String(siteUrl ?? ''));
    if (site.protocol === 'https:' && !site.port && !site.username) allowed.add(site.hostname.toLowerCase());
  } catch { /* no site host */ }

  /** The URL as a URL object when it may be fetched, else null. */
  function checked(raw) {
    let u;
    try { u = new URL(String(raw)); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!allowed.has(u.hostname.toLowerCase())) return null;
    return u;
  }

  /** The body, refused once it passes `maxBytes` (reading stops there). */
  async function readCapped(res) {
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) return null;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) { try { await reader.cancel(); } catch { /* gone */ } return null; }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > maxBytes ? null : buf;
  }

  /** The host's addresses, all of which must be public. (Not pinned: see the module note.) */
  async function publicHost(host) {
    let list;
    try { list = await lookup(host); } catch { return false; }
    const addrs = (Array.isArray(list) ? list : [list]).map((a) => (typeof a === 'string' ? a : a?.address));
    return addrs.length > 0 && addrs.every((a) => typeof a === 'string' && isPublicIp(a));
  }

  /** ONE deadline for the whole chain, redirects and body included. */
  async function fetchOnce(src) {
    const signal = AbortSignal.timeout(timeoutMs);
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, error: 'unreachable' }), timeoutMs); });
    try { return await Promise.race([run(src, signal), late]); } finally { clearTimeout(timer); }
  }

  async function run(src, signal) {
    // A source that names a scheme is judged as it is (absoluteUrl would turn `file:///x` into a path on the site).
    if (/^[a-z][a-z0-9+.-]*:/i.test(String(src)) && !/^https:\/\//i.test(String(src))) return { ok: false, error: 'bad_source' };
    const first = checked(absoluteUrl(src, siteUrl));
    if (!first) return { ok: false, error: 'bad_source' };
    if (!(await publicHost(first.hostname))) return { ok: false, error: 'bad_source' };
    let u = first;
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      let res;
      try {
        res = await fetchImpl(u.href, {
          method: 'GET', redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
          headers: { Accept: 'image/webp,image/jpeg,image/png', 'User-Agent': 'bona-picker' },
          signal,
        });
      } catch { return { ok: false, error: 'unreachable' }; }
      if (res.status >= 300 && res.status < 400) {
        let next = null;
        try { next = new URL(res.headers?.get?.('location') ?? '', u); } catch { next = null; }
        const ok = next && checked(next.href) && next.hostname.toLowerCase() === first.hostname.toLowerCase();
        try { await res.body?.cancel?.(); } catch { /* gone */ }
        if (!ok) return { ok: false, error: 'redirect' };
        u = next;
        continue;
      }
      if (res.status !== 200) { try { await res.body?.cancel?.(); } catch { /* gone */ } return { ok: false, error: 'upstream' }; }
      let bytes;
      try { bytes = await readCapped(res); } catch { return { ok: false, error: 'unreachable' }; }
      if (!bytes) return { ok: false, error: 'too_big' };
      const type = sniffImage(bytes);
      if (!type) return { ok: false, error: 'type' };
      return { ok: true, type, bytes };
    }
    return { ok: false, error: 'redirect' };
  }

  /** key -> { at, value } (Map order = least recently used first). */
  const cache = new Map();
  const running = new Map();
  /**
   * The thumbnail of `src`, as `{ ok: true, type, bytes }` or `{ ok: false, error }`. `key` (the listing id) names the cache entry.
   * @param {string} key @param {string} src
   */
  async function get(key, src) {
    const t = now();
    const hit = cache.get(key);
    if (hit && hit.src === src && t - hit.at < (hit.value.ok ? THUMB_CACHE_MS : THUMB_FAIL_MS)) { cache.delete(key); cache.set(key, hit); return hit.value; }
    if (running.has(key)) return running.get(key);
    const p = fetchOnce(src).then((value) => {
      cache.delete(key);
      cache.set(key, { at: now(), src, value });
      while (cache.size > THUMB_CACHE_ITEMS) cache.delete(cache.keys().next().value);
      return value;
    }).finally(() => running.delete(key));
    running.set(key, p);
    return p;
  }
  return { get, checked, size: () => cache.size };
}
