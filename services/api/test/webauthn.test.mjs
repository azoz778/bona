/**
 * WebAuthn verification on node:crypto (spec §3.5): the CBOR decoder, authenticatorData,
 * COSE keys, registration and assertion checks. Generated vectors come from the fake
 * authenticator in helpers/webauthn-fake.mjs (real node:crypto keys); real vectors from
 * Chrome's virtual authenticator are in fixtures/webauthn-chrome.json.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  WebAuthnError, decodeCbor, parseAuthData, coseToKey, verifyRegistration, verifyAssertion,
  checkClientData, checkCounter, challengeMatches, toBytes, MAX_INPUT_BYTES,
} from '../lib/dashboard/webauthn.mjs';
import {
  FLAG, b64url, sha256, cborHead, encodeCbor, clientData, authData, coseKeyOf, makeKeyPair,
  createFakeAuthenticator,
} from './helpers/webauthn-fake.mjs';

const RP_ID = 'api.example.test';
const ORIGIN = 'https://api.example.test';
const CHALLENGE = b64url(Buffer.alloc(32, 7));
const OTHER_CHALLENGE = b64url(Buffer.alloc(32, 8));

/** Asserts fn throws a WebAuthnError with this code. */
function refuses(fn, code) {
  assert.throws(fn, (e) => {
    assert.ok(e instanceof WebAuthnError, `expected WebAuthnError, got ${e?.constructor?.name}: ${e?.message}`);
    assert.equal(e.code, code);
    return true;
  });
}

// Keys are slow to make (RSA): one authenticator per algorithm for the whole file.
const fakes = {
  es256: createFakeAuthenticator({ alg: -7, rpId: RP_ID, origin: ORIGIN }),
  rs256: createFakeAuthenticator({ alg: -257, rpId: RP_ID, origin: ORIGIN }),
};

const regArgs = (r, over = {}) => ({
  clientDataJSON: r.clientDataJSON, attestationObject: r.attestationObject,
  expectedChallenge: CHALLENGE, origin: ORIGIN, rpId: RP_ID, ...over,
});
const getArgs = (fa, a, over = {}) => ({
  clientDataJSON: a.clientDataJSON, authenticatorData: a.authenticatorData, signature: a.signature,
  userHandle: a.userHandle, expectedChallenge: CHALLENGE, origin: ORIGIN, rpId: RP_ID,
  publicKey: fa.spkiB64, alg: fa.alg, storedCount: 0, expectedUserHandle: fa.userHandleB64, ...over,
});

// ---------------------------------------------------------------------------------------
// CBOR
// ---------------------------------------------------------------------------------------

test('decodeCbor: unsigned and negative integers, every argument width', () => {
  const cases = [
    [0, 0], [23, 0], [24, 1], [255, 1], [256, 2], [65535, 2], [65536, 4], [0xffffffff, 4],
    [0x100000000, 8], [Number.MAX_SAFE_INTEGER, 8],
  ];
  for (const [n, size] of cases) {
    assert.equal(decodeCbor(cborHead(0, n, size), { exact: true }).value, n, `uint ${n}`);
    assert.equal(decodeCbor(cborHead(1, n, size), { exact: true }).value, -1 - n, `nint ${-1 - n}`);
  }
  // Non-minimal widths still read the right value (authenticators are not always canonical).
  for (const size of [1, 2, 4, 8]) assert.equal(decodeCbor(cborHead(0, 5, size)).value, 5);
  for (const v of [-1, -24, -25, -256, -257, -1000000]) assert.equal(decodeCbor(encodeCbor(v)).value, v);
});

test('decodeCbor: an 8-byte integer past 2^53 is refused', () => {
  const b = Buffer.from([0x1b, 0x00, 0x20, 0, 0, 0, 0, 0, 0]); // 2^53
  refuses(() => decodeCbor(b), 'cbor');
  refuses(() => decodeCbor(Buffer.from([0x3b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])), 'cbor');
});

test('decodeCbor: byte strings, text, arrays, maps, true/false/null', () => {
  const bytes = decodeCbor(encodeCbor(Buffer.from([1, 2, 3])), { exact: true }).value;
  assert.ok(Buffer.isBuffer(bytes));
  assert.deepEqual([...bytes], [1, 2, 3]);
  assert.equal(decodeCbor(encodeCbor('héllo ✓'), { exact: true }).value, 'héllo ✓');
  assert.deepEqual(decodeCbor(encodeCbor([1, -2, 'x', [true, false, null]]), { exact: true }).value,
    [1, -2, 'x', [true, false, null]]);
  const m = decodeCbor(encodeCbor(new Map([[1, 2], [-1, 'a'], ['fmt', Buffer.from([9])]])), { exact: true }).value;
  assert.ok(m instanceof Map);
  assert.equal(m.get(1), 2);
  assert.equal(m.get(-1), 'a');
  assert.deepEqual([...m.get('fmt')], [9]);
  // A long byte string with a 2-byte length.
  const long = Buffer.alloc(300, 0xab);
  assert.equal(decodeCbor(encodeCbor(long), { exact: true }).value.length, 300);
  // A decoded byte string is a copy, not a view of the input.
  const src = encodeCbor(Buffer.from([1, 2]));
  const out = decodeCbor(src).value;
  src[1] = 99;
  assert.equal(out[0], 1);
});

test('decodeCbor: returns how many bytes the item used; exact refuses trailing bytes', () => {
  const buf = Buffer.concat([encodeCbor([1, 2]), Buffer.from([0x00])]);
  const r = decodeCbor(buf);
  assert.deepEqual(r.value, [1, 2]);
  assert.equal(r.length, 3);
  refuses(() => decodeCbor(buf, { exact: true }), 'cbor');
});

test('decodeCbor: indefinite lengths, break, reserved values, tags, floats, undefined are refused', () => {
  const bad = [
    [0x5f, 0x41, 0x00, 0xff], // indefinite byte string
    [0x7f, 0x61, 0x61, 0xff], // indefinite text
    [0x9f, 0x01, 0xff], // indefinite array
    [0xbf, 0x01, 0x02, 0xff], // indefinite map
    [0xff], // break
    [0x1c], [0x1d], [0x1e], // reserved argument widths
    [0xc0, 0x61, 0x61], // tag 0
    [0xf9, 0x3c, 0x00], // float16
    [0xfa, 0, 0, 0, 0], // float32
    [0xfb, 0, 0, 0, 0, 0, 0, 0, 0], // float64
    [0xf7], // undefined
    [0xe0], // simple value 0
    [0xf8, 0x20], // simple value 32
  ];
  for (const b of bad) refuses(() => decodeCbor(Buffer.from(b)), 'cbor');
});

test('decodeCbor: nesting depth 8 is read, depth 9 is refused', () => {
  const nest = (n) => { let v = 1; for (let k = 0; k < n; k++) v = [v]; return v; };
  assert.deepEqual(decodeCbor(encodeCbor(nest(8)), { exact: true }).value, nest(8));
  refuses(() => decodeCbor(encodeCbor(nest(9))), 'cbor');
  const nestMap = (n) => { let v = 1; for (let k = 0; k < n; k++) v = new Map([[1, v]]); return v; };
  decodeCbor(encodeCbor(nestMap(8)));
  refuses(() => decodeCbor(encodeCbor(nestMap(9))), 'cbor');
});

test('decodeCbor: never reads past the buffer', () => {
  const bad = [
    [], // empty
    [0x18], // 1-byte argument missing
    [0x19, 0x01], // 2-byte argument cut
    [0x1a, 0, 0, 1], // 4-byte argument cut
    [0x1b, 0, 0, 0, 0, 0, 0, 1], // 8-byte argument cut
    [0x45, 1, 2, 3], // bytes(5) with 3
    [0x65, 0x61, 0x62], // text(5) with 2
    [0x83, 0x01, 0x02], // array(3) with 2
    [0xa2, 0x01, 0x02, 0x03], // map(2) with 1.5 entries
    [0x5a, 0xff, 0xff, 0xff, 0xff], // bytes(4 GB)
    [0x9b, 0, 0, 0x01, 0, 0, 0, 0, 0], // array(2^40)
    [0xbb, 0, 0, 0x01, 0, 0, 0, 0, 0], // map(2^40)
  ];
  for (const b of bad) refuses(() => decodeCbor(Buffer.from(b)), 'cbor');
});

test('decodeCbor: maps must have int or text keys and no duplicates; text must be UTF-8', () => {
  refuses(() => decodeCbor(Buffer.from([0xa2, 0x01, 0x02, 0x01, 0x03])), 'cbor'); // {1:2, 1:3}
  refuses(() => decodeCbor(Buffer.from([0xa2, 0x61, 0x61, 0x01, 0x61, 0x61, 0x02])), 'cbor'); // {"a":1,"a":2}
  refuses(() => decodeCbor(Buffer.from([0xa1, 0x41, 0x00, 0x01])), 'cbor'); // {h'00': 1}
  refuses(() => decodeCbor(Buffer.from([0xa1, 0x80, 0x01])), 'cbor'); // {[]: 1}
  refuses(() => decodeCbor(Buffer.from([0xa1, 0xf5, 0x01])), 'cbor'); // {true: 1}
  refuses(() => decodeCbor(Buffer.from([0x62, 0xc3, 0x28])), 'cbor'); // invalid UTF-8
});

test('decodeCbor: refuses a non-buffer input', () => {
  refuses(() => decodeCbor('a0'), 'cbor');
  refuses(() => decodeCbor(null), 'cbor');
  assert.ok(decodeCbor(new Uint8Array([0xa0])).value instanceof Map);
});

// ---------------------------------------------------------------------------------------
// authenticatorData
// ---------------------------------------------------------------------------------------

test('parseAuthData: rpIdHash, flags and signCount of a plain assertion authData', () => {
  const ad = authData({ rpId: RP_ID, flags: FLAG.UP | FLAG.UV | FLAG.BE | FLAG.BS, signCount: 0x01020304 });
  const p = parseAuthData(ad);
  assert.deepEqual(p.rpIdHash, sha256(Buffer.from(RP_ID)));
  assert.deepEqual(p.flags, { up: true, uv: true, be: true, bs: true, at: false, ed: false });
  assert.equal(p.signCount, 0x01020304);
  assert.equal(p.credId, undefined);
  assert.equal(p.cosePublicKey, undefined);
});

test('parseAuthData: attested credential data and extensions', () => {
  const fa = fakes.es256;
  const coseKey = encodeCbor(fa.coseKey);
  const aaguid = Buffer.alloc(16, 0x11);
  const ad = authData({ rpId: RP_ID, flags: FLAG.UP | FLAG.UV | FLAG.AT, credId: fa.credId, coseKey, aaguid });
  const p = parseAuthData(ad);
  assert.equal(p.flags.at, true);
  assert.deepEqual(p.aaguid, aaguid);
  assert.deepEqual(p.credId, fa.credId);
  assert.ok(p.cosePublicKey instanceof Map);
  assert.equal(p.cosePublicKey.get(3), -7);

  const ext = encodeCbor(new Map([['credProtect', 2]]));
  const withExt = authData({ rpId: RP_ID, flags: FLAG.UP | FLAG.UV | FLAG.AT | FLAG.ED, credId: fa.credId, coseKey, extensions: ext });
  assert.equal(parseAuthData(withExt).extensions.get('credProtect'), 2);
  const extOnly = authData({ rpId: RP_ID, flags: FLAG.UP | FLAG.ED, extensions: ext });
  assert.equal(parseAuthData(extOnly).extensions.get('credProtect'), 2);
});

test('parseAuthData: refuses short, truncated and over-long authData', () => {
  const fa = fakes.es256;
  const coseKey = encodeCbor(fa.coseKey);
  refuses(() => parseAuthData(Buffer.alloc(36)), 'auth_data');
  refuses(() => parseAuthData('not bytes'), 'auth_data');
  // AT set but nothing after the 37 bytes, or the credential id cut short.
  const head = authData({ rpId: RP_ID, flags: FLAG.UP | FLAG.AT });
  refuses(() => parseAuthData(head), 'auth_data');
  const full = authData({ rpId: RP_ID, flags: FLAG.UP | FLAG.UV | FLAG.AT, credId: fa.credId, coseKey });
  refuses(() => parseAuthData(full.subarray(0, 37 + 16 + 2 + 10)), 'auth_data');
  // COSE key cut short.
  refuses(() => parseAuthData(full.subarray(0, full.length - 3)), 'cbor');
  // Trailing bytes without ED.
  refuses(() => parseAuthData(Buffer.concat([full, Buffer.from([0])])), 'auth_data');
  refuses(() => parseAuthData(Buffer.concat([authData({ rpId: RP_ID, flags: FLAG.UP }), Buffer.from([0])])), 'auth_data');
  // ED set but extensions not a map, missing, or followed by junk.
  const edFlags = FLAG.UP | FLAG.ED;
  refuses(() => parseAuthData(authData({ rpId: RP_ID, flags: edFlags })), 'auth_data');
  refuses(() => parseAuthData(authData({ rpId: RP_ID, flags: edFlags, extensions: encodeCbor([1]) })), 'auth_data');
  refuses(() => parseAuthData(authData({ rpId: RP_ID, flags: edFlags, extensions: Buffer.concat([encodeCbor(new Map()), Buffer.from([0])]) })), 'cbor');
  // Credential id of 0 or more than 1023 bytes.
  refuses(() => parseAuthData(authData({ rpId: RP_ID, flags: FLAG.UP | FLAG.AT, credId: Buffer.alloc(0), coseKey })), 'auth_data');
  refuses(() => parseAuthData(authData({ rpId: RP_ID, flags: FLAG.UP | FLAG.AT, credId: Buffer.alloc(1024, 1), coseKey })), 'auth_data');
  assert.equal(parseAuthData(authData({ rpId: RP_ID, flags: FLAG.UP | FLAG.AT, credId: Buffer.alloc(1023, 1), coseKey })).credId.length, 1023);
  // Backup state without backup eligibility (WebAuthn L3).
  refuses(() => parseAuthData(authData({ rpId: RP_ID, flags: FLAG.UP | FLAG.BS })), 'auth_data');
});

// ---------------------------------------------------------------------------------------
// COSE keys
// ---------------------------------------------------------------------------------------

test('coseToKey: ES256 and RS256 keys become KeyObjects', () => {
  const ec = coseToKey(fakes.es256.coseKey);
  assert.equal(ec.alg, -7);
  assert.equal(ec.key.type, 'public');
  assert.equal(ec.key.asymmetricKeyType, 'ec');
  assert.equal(ec.key.export({ type: 'spki', format: 'der' }).toString('base64'), fakes.es256.spkiB64);
  const rsa = coseToKey(fakes.rs256.coseKey);
  assert.equal(rsa.alg, -257);
  assert.equal(rsa.key.asymmetricKeyType, 'rsa');
  assert.equal(rsa.key.export({ type: 'spki', format: 'der' }).toString('base64'), fakes.rs256.spkiB64);
});

test('coseToKey: refuses bad EC keys', () => {
  const base = fakes.es256.coseKey;
  const edit = (k, v) => { const m = new Map(base); if (v === undefined) m.delete(k); else m.set(k, v); return m; };
  refuses(() => coseToKey(edit(-1, 2)), 'key'); // P-384
  refuses(() => coseToKey(edit(-1, undefined)), 'key');
  refuses(() => coseToKey(edit(-2, undefined)), 'key');
  refuses(() => coseToKey(edit(-3, undefined)), 'key');
  refuses(() => coseToKey(edit(-2, base.get(-2).subarray(1))), 'key'); // 31 bytes
  refuses(() => coseToKey(edit(-3, Buffer.concat([base.get(-3), Buffer.from([0])]))), 'key'); // 33 bytes
  refuses(() => coseToKey(edit(-2, 'x')), 'key');
  // A point that is not on the curve.
  const y = Buffer.from(base.get(-3)); y[31] ^= 1;
  refuses(() => coseToKey(edit(-3, y)), 'key');
  refuses(() => coseToKey('not a map'), 'key');
});

test('coseToKey: refuses small RSA keys and unknown algorithms', () => {
  const small = makeKeyPair(-257, { modulusLength: 1024 });
  refuses(() => coseToKey(coseKeyOf(small.publicKey, -257)), 'key');
  const edit = (base, k, v) => { const m = new Map(base); if (v === undefined) m.delete(k); else m.set(k, v); return m; };
  refuses(() => coseToKey(edit(fakes.rs256.coseKey, -2, undefined)), 'key');
  refuses(() => coseToKey(edit(fakes.rs256.coseKey, -1, Buffer.alloc(0))), 'key');
  refuses(() => coseToKey(edit(fakes.es256.coseKey, 3, -8)), 'alg'); // EdDSA
  refuses(() => coseToKey(edit(fakes.es256.coseKey, 3, -35)), 'alg'); // ES384
  refuses(() => coseToKey(edit(fakes.es256.coseKey, 3, undefined)), 'alg');
  refuses(() => coseToKey(edit(fakes.es256.coseKey, 1, 3)), 'alg'); // kty RSA with alg -7
  refuses(() => coseToKey(edit(fakes.rs256.coseKey, 1, 2)), 'alg'); // kty EC2 with alg -257
  refuses(() => coseToKey(edit(fakes.es256.coseKey, 3, -257)), 'alg');
});

// ---------------------------------------------------------------------------------------
// small checks
// ---------------------------------------------------------------------------------------

test('challengeMatches compares base64url strings exactly', () => {
  assert.equal(challengeMatches(CHALLENGE, CHALLENGE), true);
  assert.equal(challengeMatches(CHALLENGE, OTHER_CHALLENGE), false);
  assert.equal(challengeMatches(CHALLENGE, CHALLENGE.slice(0, -1)), false);
  assert.equal(challengeMatches(CHALLENGE, ''), false);
  assert.equal(challengeMatches('', ''), false);
  assert.equal(challengeMatches(CHALLENGE, undefined), false);
  assert.equal(challengeMatches(undefined, CHALLENGE), false);
  assert.equal(challengeMatches(CHALLENGE, 42), false);
  // A live challenge is at least 16 bytes; anything shorter is never accepted.
  const short = b64url(Buffer.alloc(15, 1));
  assert.equal(challengeMatches(short, short), false);
  const min = b64url(Buffer.alloc(16, 1));
  assert.equal(challengeMatches(min, min), true);
});

test('checkCounter: both zero pass; otherwise the new count must go up', () => {
  assert.doesNotThrow(() => checkCounter(0, 0));
  assert.doesNotThrow(() => checkCounter(0, 1));
  assert.doesNotThrow(() => checkCounter(5, 6));
  refuses(() => checkCounter(5, 5), 'counter');
  refuses(() => checkCounter(5, 4), 'counter');
  refuses(() => checkCounter(5, 0), 'counter');
  refuses(() => checkCounter(-1, 3), 'counter');
  refuses(() => checkCounter(NaN, 3), 'counter');
  refuses(() => checkCounter('1', 3), 'counter');
  refuses(() => checkCounter(1.5, 3), 'counter');
  refuses(() => checkCounter(null, 0), 'counter');
});

test('checkClientData: type, challenge, origin, crossOrigin', () => {
  const ok = clientData({ type: 'webauthn.get', challenge: CHALLENGE, origin: ORIGIN });
  const want = { type: 'webauthn.get', expectedChallenge: CHALLENGE, origin: ORIGIN };
  assert.equal(checkClientData(ok, want).type, 'webauthn.get');
  refuses(() => checkClientData(ok, { ...want, type: 'webauthn.create' }), 'type');
  refuses(() => checkClientData(ok, { ...want, expectedChallenge: OTHER_CHALLENGE }), 'challenge');
  refuses(() => checkClientData(ok, { ...want, expectedChallenge: null }), 'challenge');
  refuses(() => checkClientData(ok, { ...want, origin: 'https://evil.example' }), 'origin');
  refuses(() => checkClientData(ok, { ...want, origin: undefined }), 'origin');
  const mk = (extra) => clientData({ type: 'webauthn.get', challenge: CHALLENGE, origin: ORIGIN, extra });
  refuses(() => checkClientData(mk({ crossOrigin: true }), want), 'cross_origin');
  refuses(() => checkClientData(mk({ topOrigin: 'https://evil.example' }), want), 'cross_origin');
  refuses(() => checkClientData(mk({ origin: ORIGIN + '/' }), want), 'origin');
  refuses(() => checkClientData(mk({ challenge: 42 }), want), 'challenge');
  refuses(() => checkClientData(mk({ tokenBinding: { status: 'present', id: 'x' } }), want), 'client_data');
  assert.doesNotThrow(() => checkClientData(mk({ tokenBinding: { status: 'supported' } }), want));
  // Not JSON, not an object, not UTF-8.
  refuses(() => checkClientData(Buffer.from('{nope'), want), 'client_data');
  refuses(() => checkClientData(Buffer.from('[1]'), want), 'client_data');
  refuses(() => checkClientData(Buffer.from('null'), want), 'client_data');
  refuses(() => checkClientData(Buffer.from([0x7b, 0xc3, 0x28, 0x7d]), want), 'client_data');
});

test('toBytes: strict base64url strings or bytes, bounded size', () => {
  assert.deepEqual([...toBytes('AQID')], [1, 2, 3]);
  assert.deepEqual([...toBytes(Buffer.from([4]))], [4]);
  assert.deepEqual([...toBytes(new Uint8Array([5]))], [5]);
  refuses(() => toBytes('AQ+D'), 'input'); // base64, not base64url
  refuses(() => toBytes('AQID='), 'input'); // padding
  refuses(() => toBytes('AQ ID'), 'input');
  refuses(() => toBytes('A'), 'input'); // impossible length
  refuses(() => toBytes('AR'), 'input'); // non-canonical trailing bits
  refuses(() => toBytes(''), 'input');
  refuses(() => toBytes(Buffer.alloc(0)), 'input');
  refuses(() => toBytes(null), 'input');
  refuses(() => toBytes(123), 'input');
  refuses(() => toBytes({}), 'input');
  refuses(() => toBytes(Buffer.alloc(MAX_INPUT_BYTES + 1)), 'input');
  refuses(() => toBytes('A'.repeat(Math.ceil((MAX_INPUT_BYTES + 1) * 4 / 3) + 4)), 'input');
  assert.equal(toBytes(Buffer.alloc(MAX_INPUT_BYTES)).length, MAX_INPUT_BYTES);
});

// ---------------------------------------------------------------------------------------
// registration
// ---------------------------------------------------------------------------------------

for (const [name, fa] of Object.entries(fakes)) {
  test(`verifyRegistration (${name}): a good response gives the credential`, () => {
    const r = fa.register({ challenge: CHALLENGE });
    const out = verifyRegistration(regArgs(r));
    assert.deepEqual(out, { credId: fa.credIdB64, publicKey: fa.spkiB64, alg: fa.alg, signCount: 0 });
    // Bytes work as well as base64url strings.
    const bytes = verifyRegistration(regArgs(r, {
      clientDataJSON: Buffer.from(r.clientDataJSON, 'base64url'),
      attestationObject: Buffer.from(r.attestationObject, 'base64url'),
    }));
    assert.deepEqual(bytes, out);
  });
}

test('verifyRegistration: any attestation format is accepted (statement not checked)', () => {
  const r = fakes.es256.register({
    challenge: CHALLENGE, fmt: 'packed',
    attStmt: new Map([['alg', -7], ['sig', Buffer.from('junk')], ['x5c', [Buffer.from('cert')]]]),
  });
  assert.equal(verifyRegistration(regArgs(r)).credId, fakes.es256.credIdB64);
});

test('verifyRegistration: clientData refusals', () => {
  const fa = fakes.es256;
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE, type: 'webauthn.get' }))), 'type');
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: OTHER_CHALLENGE }))), 'challenge');
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE }), { expectedChallenge: undefined })), 'challenge');
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE, origin: 'https://evil.example' }))), 'origin');
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE }), { origin: 'http://api.example.test' })), 'origin');
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE, extra: { crossOrigin: true } }))), 'cross_origin');
});

test('verifyRegistration: authenticatorData refusals', () => {
  const fa = fakes.es256;
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE, rpId: 'evil.example' }))), 'rp');
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE }), { rpId: 'example.test' })), 'rp');
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE, flags: FLAG.UV | FLAG.AT }))), 'up');
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE, flags: FLAG.UP | FLAG.AT }))), 'uv');
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE, flags: FLAG.UP | FLAG.UV }))), 'no_credential');
  const ed = new Map(fa.coseKey); ed.set(3, -8);
  refuses(() => verifyRegistration(regArgs(fa.register({ challenge: CHALLENGE, coseKey: encodeCbor(ed) }))), 'alg');
});

test('verifyRegistration: attestationObject refusals', () => {
  const fa = fakes.es256;
  const good = fa.register({ challenge: CHALLENGE });
  const ad = good.authData;
  const att = (m) => fa.register({ challenge: CHALLENGE, attestation: encodeCbor(m) });
  refuses(() => verifyRegistration(regArgs(att(new Map([['fmt', 'none'], ['attStmt', new Map()]])))), 'cbor');
  refuses(() => verifyRegistration(regArgs(att(new Map([['fmt', 1], ['attStmt', new Map()], ['authData', ad]])))), 'cbor');
  refuses(() => verifyRegistration(regArgs(att(new Map([['fmt', 'none'], ['attStmt', []], ['authData', ad]])))), 'cbor');
  refuses(() => verifyRegistration(regArgs(att(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', 'x']])))), 'cbor');
  refuses(() => verifyRegistration(regArgs(att([1, 2, 3]))), 'cbor');
  // Truncated and trailing bytes.
  const raw = Buffer.from(good.attestationObject, 'base64url');
  refuses(() => verifyRegistration(regArgs(good, { attestationObject: raw.subarray(0, raw.length - 1) })), 'cbor');
  refuses(() => verifyRegistration(regArgs(good, { attestationObject: Buffer.concat([raw, Buffer.from([0])]) })), 'cbor');
  // Bad encodings of the inputs themselves.
  refuses(() => verifyRegistration(regArgs(good, { attestationObject: good.attestationObject + '=' })), 'input');
  refuses(() => verifyRegistration(regArgs(good, { clientDataJSON: undefined })), 'input');
  refuses(() => verifyRegistration(regArgs(good, { clientDataJSON: b64url(Buffer.from('nope')) })), 'client_data');
});

// ---------------------------------------------------------------------------------------
// assertion
// ---------------------------------------------------------------------------------------

for (const [name, fa] of Object.entries(fakes)) {
  test(`verifyAssertion (${name}): a good signature passes`, () => {
    const a = fa.assert({ challenge: CHALLENGE });
    assert.deepEqual(verifyAssertion(getArgs(fa, a)), { signCount: 0 });
    // The public key may also be given as SPKI bytes or a KeyObject.
    assert.deepEqual(verifyAssertion(getArgs(fa, a, { publicKey: Buffer.from(fa.spkiB64, 'base64') })), { signCount: 0 });
    assert.deepEqual(verifyAssertion(getArgs(fa, a, { publicKey: fa.publicKey })), { signCount: 0 });
  });

  test(`verifyAssertion (${name}): one flipped signature byte is refused`, () => {
    const a = fa.assert({ challenge: CHALLENGE });
    const sig = Buffer.from(a.signature, 'base64url');
    sig[sig.length - 1] ^= 1;
    refuses(() => verifyAssertion(getArgs(fa, a, { signature: b64url(sig) })), 'signature');
  });

  test(`verifyAssertion (${name}): signed data that was changed is refused`, () => {
    const a = fa.assert({ challenge: CHALLENGE, signCount: 7 });
    const ad = Buffer.from(a.authenticatorData, 'base64url');
    ad[36] = 8; // signCount 7 -> 8 after signing
    refuses(() => verifyAssertion(getArgs(fa, a, { authenticatorData: b64url(ad) })), 'signature');
    // Same challenge, other clientData bytes.
    const cd = clientData({ type: 'webauthn.get', challenge: CHALLENGE, origin: ORIGIN, extra: { other: 1 } });
    refuses(() => verifyAssertion(getArgs(fa, a, { clientDataJSON: b64url(cd) })), 'signature');
  });
}

test('verifyAssertion: ES256 needs a DER signature; raw r||s is refused', () => {
  const fa = fakes.es256;
  const a = fa.assert({ challenge: CHALLENGE, sigFormat: 'raw' });
  assert.equal(Buffer.from(a.signature, 'base64url').length, 64);
  refuses(() => verifyAssertion(getArgs(fa, a)), 'signature');
});

test('verifyAssertion: a signature by another key is refused', () => {
  const other = createFakeAuthenticator({ alg: -7, rpId: RP_ID, origin: ORIGIN, userHandle: fakes.es256.userHandle });
  const a = other.assert({ challenge: CHALLENGE });
  refuses(() => verifyAssertion(getArgs(fakes.es256, a)), 'signature');
});

test('verifyAssertion: clientData and authenticatorData refusals', () => {
  const fa = fakes.es256;
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, type: 'webauthn.create' }))), 'type');
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: OTHER_CHALLENGE }))), 'challenge');
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, origin: 'https://evil.example' }))), 'origin');
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, extra: { crossOrigin: true } }))), 'cross_origin');
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, rpId: 'evil.example' }))), 'rp');
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, flags: FLAG.UV }))), 'up');
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, flags: FLAG.UP }))), 'uv');
  refuses(() => verifyAssertion(getArgs(fa, { ...fa.assert({ challenge: CHALLENGE }), authenticatorData: b64url(Buffer.alloc(36)) })), 'auth_data');
});

test('verifyAssertion: userHandle must match when present', () => {
  const fa = fakes.es256;
  const a = fa.assert({ challenge: CHALLENGE });
  refuses(() => verifyAssertion(getArgs(fa, a, { expectedUserHandle: b64url(Buffer.alloc(16, 1)) })), 'user_handle');
  refuses(() => verifyAssertion(getArgs(fa, a, { expectedUserHandle: null })), 'user_handle');
  refuses(() => verifyAssertion(getArgs(fa, a, { userHandle: b64url(Buffer.alloc(16, 1)) })), 'user_handle');
  // Absent userHandle passes (spec §3.3: "when present") unless the caller requires it.
  for (const absent of [null, undefined, '']) {
    assert.deepEqual(verifyAssertion(getArgs(fa, a, { userHandle: absent })), { signCount: 0 });
    refuses(() => verifyAssertion(getArgs(fa, a, { userHandle: absent, requireUserHandle: true })), 'user_handle');
  }
  // Bytes work too.
  assert.deepEqual(verifyAssertion(getArgs(fa, a, { userHandle: fa.userHandle, expectedUserHandle: fa.userHandle })), { signCount: 0 });
});

test('verifyAssertion: counter rule (either non-zero -> must go up; both zero passes)', () => {
  const fa = fakes.es256;
  assert.deepEqual(verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, signCount: 0 }), { storedCount: 0 })), { signCount: 0 });
  assert.deepEqual(verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, signCount: 6 }), { storedCount: 5 })), { signCount: 6 });
  assert.deepEqual(verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, signCount: 1 }), { storedCount: 0 })), { signCount: 1 });
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, signCount: 5 }), { storedCount: 5 })), 'counter');
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, signCount: 4 }), { storedCount: 5 })), 'counter');
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, signCount: 0 }), { storedCount: 5 })), 'counter');
  refuses(() => verifyAssertion(getArgs(fa, fa.assert({ challenge: CHALLENGE, signCount: 1 }), { storedCount: undefined })), 'counter');
  // The signature is checked first: a counter refusal means the key really signed (a clone).
  const bad = fa.assert({ challenge: CHALLENGE, signCount: 4 });
  const sig = Buffer.from(bad.signature, 'base64url'); sig[sig.length - 1] ^= 1;
  refuses(() => verifyAssertion(getArgs(fa, bad, { storedCount: 5, signature: b64url(sig) })), 'signature');
});

test('verifyAssertion: the stored algorithm must fit the stored key', () => {
  const es = fakes.es256;
  const rs = fakes.rs256;
  refuses(() => verifyAssertion(getArgs(es, es.assert({ challenge: CHALLENGE }), { alg: -257 })), 'alg');
  refuses(() => verifyAssertion(getArgs(rs, rs.assert({ challenge: CHALLENGE }), { alg: -7 })), 'alg');
  refuses(() => verifyAssertion(getArgs(es, es.assert({ challenge: CHALLENGE }), { alg: -8 })), 'alg');
  refuses(() => verifyAssertion(getArgs(es, es.assert({ challenge: CHALLENGE }), { alg: undefined })), 'alg');
  refuses(() => verifyAssertion(getArgs(es, es.assert({ challenge: CHALLENGE }), { publicKey: 'bm90IGEga2V5' })), 'key');
  refuses(() => verifyAssertion(getArgs(es, es.assert({ challenge: CHALLENGE }), { publicKey: null })), 'key');
  // A P-384 key under alg -7 is refused.
  const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey;
  refuses(() => verifyAssertion(getArgs(es, es.assert({ challenge: CHALLENGE }), { publicKey: p384 })), 'alg');
  // A private key is never accepted where the public one belongs.
  refuses(() => verifyAssertion(getArgs(es, es.assert({ challenge: CHALLENGE }), { publicKey: es.privateKey })), 'key');
});

test('WebAuthnError carries only the code', () => {
  const e = new WebAuthnError('origin');
  assert.equal(e.code, 'origin');
  assert.equal(e.message, 'origin');
  assert.equal(e.name, 'WebAuthnError');
  assert.ok(e instanceof Error);
});

// ---------------------------------------------------------------------------------------
// real vectors: Chrome's virtual authenticator (CDP WebAuthn, ctap2 + internal + UV),
// captured by a script kept outside the repo. Throwaway virtual keys, no secret.
// ---------------------------------------------------------------------------------------

const CHROME_FIXTURE = new URL('./fixtures/webauthn-chrome.json', import.meta.url);
const chrome = fs.existsSync(CHROME_FIXTURE) ? JSON.parse(fs.readFileSync(CHROME_FIXTURE, 'utf8')) : null;
const chromeSkip = chrome ? false : 'fixtures/webauthn-chrome.json is missing (Chrome capture not run)';

const chromeReg = (v, over = {}) => ({
  clientDataJSON: v.create.clientDataJSON, attestationObject: v.create.attestationObject,
  expectedChallenge: v.challenges.create, origin: chrome.origin, rpId: chrome.rpId, ...over,
});
const chromeGet = (v, reg, over = {}) => ({
  clientDataJSON: v.get.clientDataJSON, authenticatorData: v.get.authenticatorData, signature: v.get.signature,
  userHandle: v.get.userHandle, expectedChallenge: v.challenges.get, origin: chrome.origin, rpId: chrome.rpId,
  publicKey: reg.publicKey, alg: reg.alg, storedCount: reg.signCount, expectedUserHandle: v.userId, ...over,
});

for (const name of ['es256', 'rs256']) {
  test(`Chrome vector (${name}): registration then sign-in pass`, { skip: chromeSkip }, () => {
    const v = chrome[name];
    const reg = verifyRegistration(chromeReg(v));
    assert.equal(reg.alg, v.alg);
    assert.equal(reg.credId, v.create.rawId);
    assert.equal(v.get.rawId, reg.credId);
    const key = crypto.createPublicKey({ key: Buffer.from(reg.publicKey, 'base64'), format: 'der', type: 'spki' });
    assert.equal(key.asymmetricKeyType, v.alg === -7 ? 'ec' : 'rsa');
    const out = verifyAssertion(chromeGet(v, reg, { requireUserHandle: true }));
    assert.ok(out.signCount > reg.signCount, `count ${reg.signCount} -> ${out.signCount}`);
    // Same signature, counter already at the new value: a replay is refused.
    refuses(() => verifyAssertion(chromeGet(v, reg, { storedCount: out.signCount })), 'counter');
  });

  test(`Chrome vector (${name}): one flipped signature byte is refused`, { skip: chromeSkip }, () => {
    const v = chrome[name];
    const reg = verifyRegistration(chromeReg(v));
    for (const at of [0, 10, -1]) {
      const sig = Buffer.from(v.get.signature, 'base64url');
      sig[at < 0 ? sig.length + at : at] ^= 0x01;
      refuses(() => verifyAssertion(chromeGet(v, reg, { signature: b64url(sig) })), 'signature');
    }
  });

  test(`Chrome vector (${name}): wrong origin is refused`, { skip: chromeSkip }, () => {
    const v = chrome[name];
    const reg = verifyRegistration(chromeReg(v));
    for (const origin of ['http://localhost:8798', 'https://localhost:8799', 'http://localhost', 'https://api.bona-real-estate.com']) {
      refuses(() => verifyRegistration(chromeReg(v, { origin })), 'origin');
      refuses(() => verifyAssertion(chromeGet(v, reg, { origin })), 'origin');
    }
  });

  test(`Chrome vector (${name}): other challenge, rpId or user handle is refused`, { skip: chromeSkip }, () => {
    const v = chrome[name];
    const reg = verifyRegistration(chromeReg(v));
    refuses(() => verifyRegistration(chromeReg(v, { expectedChallenge: v.challenges.get })), 'challenge');
    refuses(() => verifyAssertion(chromeGet(v, reg, { expectedChallenge: v.challenges.create })), 'challenge');
    refuses(() => verifyRegistration(chromeReg(v, { rpId: 'api.bona-real-estate.com' })), 'rp');
    refuses(() => verifyAssertion(chromeGet(v, reg, { rpId: 'api.bona-real-estate.com' })), 'rp');
    const other = name === 'es256' ? chrome.rs256.userId : chrome.es256.userId;
    refuses(() => verifyAssertion(chromeGet(v, reg, { expectedUserHandle: other })), 'user_handle');
    // The registration response is not an assertion, and the other way round.
    refuses(() => verifyAssertion(chromeGet(v, reg, { clientDataJSON: v.create.clientDataJSON, expectedChallenge: v.challenges.create })), 'type');
  });
}

test('Chrome vectors: a key from one credential does not verify the other', { skip: chromeSkip }, () => {
  const es = verifyRegistration(chromeReg(chrome.es256));
  const rs = verifyRegistration(chromeReg(chrome.rs256));
  refuses(() => verifyAssertion(chromeGet(chrome.es256, es, { publicKey: rs.publicKey, alg: rs.alg })), 'signature');
  refuses(() => verifyAssertion(chromeGet(chrome.es256, es, { publicKey: rs.publicKey })), 'alg');
});
