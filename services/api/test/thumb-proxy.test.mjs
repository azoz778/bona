/** The picker's thumbnail proxy: what it will fetch, what it will not, and what it keeps (design-bona.md §2.4). Fake fetch only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createThumbProxy, sniffImage, isPublicIp, THUMB_MAX_BYTES, THUMB_CACHE_ITEMS } from '../lib/thumb-proxy.mjs';
import { endsAt } from './helpers/time.mjs';

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(64, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const SITE = 'https://bona.azoz.uk';
const good = (body = WEBP, extra = {}) => ({ status: 200, headers: new Headers(extra.headers ?? {}), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) });
const redirect = (to) => ({ status: 302, headers: new Headers({ location: to }), arrayBuffer: async () => new ArrayBuffer(0) });
function fake(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return handler(url, calls.length); };
  return { fetchImpl, calls };
}
const pub = async () => [{ address: '93.184.216.34', family: 4 }];
const proxy = (f, over = {}) => createThumbProxy({ fetchImpl: f.fetchImpl, siteUrl: SITE, lookup: pub, ...over });

test('sniff: jpeg, png and webp by their first bytes; anything else (svg, html, short) is null', () => {
  assert.equal(sniffImage(WEBP), 'image/webp');
  assert.equal(sniffImage(JPG), 'image/jpeg');
  assert.equal(sniffImage(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)])), 'image/png');
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(sniffImage(Buffer.from('<html>')), null);
  assert.equal(sniffImage(null), null);
});

test('a listed host is fetched with nothing of the member on the request; the type comes from the bytes, not the header', async () => {
  const f = fake(() => good(WEBP, { headers: { 'content-type': 'text/html' } }));
  const r = await proxy(f).get('BONA-W001', 'https://tk-storage.azoz.uk/x/website-thumbs/a.webp');
  assert.equal(r.ok, true);
  assert.equal(r.type, 'image/webp');
  assert.equal(f.calls.length, 1);
  const init = f.calls[0].init;
  assert.equal(init.redirect, 'manual');
  assert.equal(init.credentials, 'omit');
  assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'User-Agent']);
  assert.ok(init.signal, 'a timeout is set');
});

test('a site-relative thumbnail is read from the site\'s own host', async () => {
  const f = fake(() => good(JPG));
  const r = await proxy(f).get('BONA-W002', '/listings/a/01-thumb.webp');
  assert.equal(r.ok, true);
  assert.equal(f.calls[0].url, 'https://bona.azoz.uk/listings/a/01-thumb.webp');
});

test('SSRF: another host, an IP address, a user@host, a port, http, a sub-domain and a look-alike are all refused without a request', async () => {
  const f = fake(() => good());
  const p = proxy(f);
  const bad = [
    'https://evil.example/a.webp', 'https://169.254.169.254/latest/meta-data', 'https://127.0.0.1/a.webp', 'https://[::1]/a.webp',
    'https://tk-storage.azoz.uk@evil.example/a.webp', 'https://evil.example@tk-storage.azoz.uk.evil.example/a.webp',
    'https://tk-storage.azoz.uk:8443/a.webp', 'http://tk-storage.azoz.uk/a.webp', 'https://x.tk-storage.azoz.uk/a.webp',
    'https://tk-storage.azoz.uk.evil.example/a.webp', 'https://bona-real-estate.com.evil.example/a.webp', 'file:///etc/passwd', 'javascript:alert(1)',
  ];
  for (const [i, src] of bad.entries()) {
    const r = await p.get(`K${i}`, src);
    assert.deepEqual([r.ok, r.error], [false, 'bad_source'], src);
  }
  assert.equal(f.calls.length, 0);
});

test('a redirect to another host is refused; to the same host it is followed (twice at most)', async () => {
  const other = fake((u) => redirect('https://evil.example/a.webp'));
  assert.equal((await proxy(other).get('A', 'https://tk-storage.azoz.uk/a.webp')).error, 'redirect');
  assert.equal(other.calls.length, 1, 'the other host is never asked');

  const ip = fake(() => redirect('https://169.254.169.254/'));
  assert.equal((await proxy(ip).get('B', 'https://tk-storage.azoz.uk/a.webp')).error, 'redirect');

  const down = fake(() => redirect('http://tk-storage.azoz.uk/a.webp'));
  assert.equal((await proxy(down).get('C', 'https://tk-storage.azoz.uk/a.webp')).error, 'redirect');

  const same = fake((u, n) => (n === 1 ? redirect('/moved/a.webp') : good()));
  const r = await proxy(same).get('D', 'https://tk-storage.azoz.uk/a.webp');
  assert.equal(r.ok, true);
  assert.equal(same.calls[1].url, 'https://tk-storage.azoz.uk/moved/a.webp');

  const loop = fake(() => redirect('/again'));
  assert.equal((await proxy(loop).get('E', 'https://tk-storage.azoz.uk/a.webp')).error, 'redirect');
  assert.equal(loop.calls.length, 3);
});

test('size: a declared length past the cap is refused unread; a body past it is cut; exactly the cap is fine', async () => {
  const declared = fake(() => ({ ...good(), headers: new Headers({ 'content-length': String(THUMB_MAX_BYTES + 1) }), arrayBuffer: async () => { throw new Error('must not be read'); } }));
  assert.equal((await proxy(declared).get('A', 'https://tk-storage.azoz.uk/a.webp')).error, 'too_big');
  const big = Buffer.concat([WEBP, Buffer.alloc(THUMB_MAX_BYTES)]);
  assert.equal((await proxy(fake(() => good(big))).get('B', 'https://tk-storage.azoz.uk/a.webp')).error, 'too_big');
  // a streamed body with no length: reading stops at the cap
  let pulled = 0;
  const stream = new ReadableStream({ pull(c) { pulled += 1; c.enqueue(new Uint8Array(100 * 1024)); } });
  const streamed = fake(() => ({ status: 200, headers: new Headers(), body: stream }));
  assert.equal((await proxy(streamed).get('C', 'https://tk-storage.azoz.uk/a.webp')).error, 'too_big');
  assert.ok(pulled <= 5, `read ${pulled} chunks`);
  const exact = Buffer.concat([WEBP, Buffer.alloc(THUMB_MAX_BYTES - WEBP.length)]);
  assert.equal((await proxy(fake(() => good(exact))).get('D', 'https://tk-storage.azoz.uk/a.webp')).ok, true);
});

test('type: svg, html and text are refused whatever the answer says; a non-200 and a network error are failures', async () => {
  for (const body of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>'), Buffer.from('<html><script>1</script></html>'), Buffer.alloc(40)]) {
    const r = await proxy(fake(() => good(body, { headers: { 'content-type': 'image/webp' } }))).get('T', 'https://tk-storage.azoz.uk/a.webp');
    assert.deepEqual([r.ok, r.error], [false, 'type']);
  }
  assert.equal((await proxy(fake(() => ({ status: 404, headers: new Headers() }))).get('N', 'https://tk-storage.azoz.uk/a.webp')).error, 'upstream');
  assert.equal((await proxy(fake(() => { throw new Error('boom'); })).get('E', 'https://tk-storage.azoz.uk/a.webp')).error, 'unreachable');
});

test('cache: a good answer is kept (one fetch), a failure for a minute, the cache holds 80 items, a changed source is fetched again', async () => {
  let clock = 1_000_000;
  const f = fake(() => good());
  const p = proxy(f, { now: () => clock });
  await p.get('A', 'https://tk-storage.azoz.uk/a.webp');
  await p.get('A', 'https://tk-storage.azoz.uk/a.webp');
  assert.equal(f.calls.length, 1);
  await p.get('A', 'https://tk-storage.azoz.uk/b.webp');
  assert.equal(f.calls.length, 2, 'the listing now names another file');
  for (let i = 0; i < THUMB_CACHE_ITEMS + 10; i += 1) await p.get(`K${i}`, 'https://tk-storage.azoz.uk/a.webp');
  assert.equal(p.size(), THUMB_CACHE_ITEMS);

  const bad = fake(() => ({ status: 500, headers: new Headers() }));
  const q = proxy(bad, { now: () => clock });
  await q.get('X', 'https://tk-storage.azoz.uk/a.webp');
  await q.get('X', 'https://tk-storage.azoz.uk/a.webp');
  assert.equal(bad.calls.length, 1, 'a failure is not asked again at once');
  clock += 61_000;
  await q.get('X', 'https://tk-storage.azoz.uk/a.webp');
  assert.equal(bad.calls.length, 2);
});

test('two requests for the same listing at once make one fetch', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const f = fake(async () => { await gate; return good(); });
  const p = proxy(f);
  const a = p.get('A', 'https://tk-storage.azoz.uk/a.webp');
  const b = p.get('A', 'https://tk-storage.azoz.uk/a.webp');
  release();
  assert.deepEqual([(await a).ok, (await b).ok], [true, true]);
  assert.equal(f.calls.length, 1);
});

test('P6: ONE deadline for the whole chain: slow redirect hops and a stalled body together end at the limit, not at 3 times it', async (t) => {
  const slow = (ms) => new Promise((r) => setTimeout(r, ms));
  const f = fake(async (u, n) => { if (n < 3) { await slow(45); return redirect('/next'); } await slow(500); return good(); });
  const r = await endsAt(t, 100, () => proxy(f, { timeoutMs: 100 }).get('A', 'https://tk-storage.azoz.uk/a.webp'), 'slow hops');
  assert.deepEqual([r.ok, r.error, f.calls.length], [false, 'unreachable', 3]);
  const stalled = fake(() => ({ status: 200, headers: new Headers(), body: new ReadableStream({ start() { /* never delivers */ } }) }));
  const s = await endsAt(t, 80, () => proxy(stalled, { timeoutMs: 80 }).get('B', 'https://tk-storage.azoz.uk/a.webp'), 'a stalled body');
  assert.equal(s.error, 'unreachable');
});

test('P7: isPublicIp refuses loopback, private, link-local, CGNAT, documentation, multicast, unspecified, v4-mapped and unique-local addresses', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '192.0.2.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '::', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '2001:db8::1', '64:ff9b::7f00:1', '::127.0.0.1', 'nonsense', '']) {
    assert.equal(isPublicIp(ip), false, ip);
  }
  for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '100.63.255.255', '2606:4700:4700::1111', '::ffff:8.8.8.8', '2a00:1450:4001::1']) assert.equal(isPublicIp(ip), true, ip);
});

test('P7: an allowed host name that resolves to an internal address (any one of several, or a failed lookup) is refused with no request', async () => {
  for (const answer of [[{ address: '127.0.0.1' }], [{ address: '93.184.216.34' }, { address: '10.0.0.5' }], [{ address: '::1' }], [{ address: '::ffff:169.254.169.254' }], [], 'throw']) {
    const f = fake(() => good());
    const r = await proxy(f, { lookup: async () => { if (answer === 'throw') throw new Error('nx'); return answer; } }).get('K', 'https://tk-storage.azoz.uk/a.webp');
    assert.deepEqual([r.ok, r.error], [false, 'bad_source'], JSON.stringify(answer));
    assert.equal(f.calls.length, 0);
  }
});

test('G7: isPublicIp also refuses the other IPv6 ranges that are not global: site-local, 6to4, NAT64, Teredo and the rest of 2001::/23, both documentation blocks, discard-only, anything outside 2000::/3', () => {
  for (const ip of [
    'fec0::1', 'feff:ffff::1', // fec0::/10 site-local (old)
    '2002:7f00:1::1', '2002:5db8:d822::1', // 2002::/16 6to4: it can embed any IPv4, 127.0.0.1 too
    '64:ff9b::808:808', '64:ff9b:1::1', // NAT64, well-known and local-use
    '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', // 2001::/32 Teredo
    '2001:2::1', '2001:1ff:ffff::1', // the rest of 2001::/23 (IETF protocol assignments: benchmarking, ORCHID)
    '2001:db8:85a3::8a2e:370:7334', '3fff::1', '3fff:fff:ffff::1', // documentation: 2001:db8::/32 and 3fff::/20
    '100::1', '100::ffff:ffff:ffff:ffff', // 100::/64 discard-only
    '1000::1', '4000::1', 'e000::1', // not in 2000::/3, the only global unicast block
  ]) assert.equal(isPublicIp(ip), false, ip);
  for (const ip of ['2001:200::1', '2001:4860:4860::8888', '2003::1', '2600::1', '3ffe:ffff::1', '::ffff:93.184.216.34']) assert.equal(isPublicIp(ip), true, ip);
});

test('G7: an allowed host name that resolves to a 6to4, Teredo, site-local or NAT64 address is refused with no request', async () => {
  for (const address of ['2002:7f00:1::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', 'fec0::1', '64:ff9b::a00:5']) {
    const f = fake(() => good());
    const r = await proxy(f, { lookup: async () => [{ address, family: 6 }] }).get('K', 'https://tk-storage.azoz.uk/a.webp');
    assert.deepEqual([r.ok, r.error], [false, 'bad_source'], address);
    assert.equal(f.calls.length, 0, address);
  }
});
