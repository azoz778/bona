/**
 * Test-only WebAuthn kit: a tiny CBOR encoder and a fake authenticator that builds
 * registration and assertion responses from node:crypto keys, shaped exactly like what a
 * browser hands to `navigator.credentials.create/get` callers (every binary field as a
 * base64url string). Used by webauthn.test.mjs and the passkey route tests.
 *
 * Nothing here is production code: it signs with keys it makes itself.
 */
import crypto from 'node:crypto';

export const FLAG = Object.freeze({ UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 });

export const b64url = (buf) => Buffer.from(buf).toString('base64url');
export const fromB64url = (s) => Buffer.from(s, 'base64url');
export const sha256 = (b) => crypto.createHash('sha256').update(b).digest();

/**
 * The head of a CBOR item: major type + argument. `size` forces the argument width
 * (0 = inline, 1, 2, 4, 8 bytes) so tests can write non-minimal lengths.
 */
export function cborHead(mt, n, size = null) {
  const width = size ?? (n < 24 ? 0 : n < 0x100 ? 1 : n < 0x10000 ? 2 : n < 0x100000000 ? 4 : 8);
  const top = mt << 5;
  if (width === 0) return Buffer.from([top | n]);
  if (width === 1) return Buffer.from([top | 24, n]);
  if (width === 2) { const b = Buffer.alloc(3); b[0] = top | 25; b.writeUInt16BE(n, 1); return b; }
  if (width === 4) { const b = Buffer.alloc(5); b[0] = top | 26; b.writeUInt32BE(n, 1); return b; }
  const b = Buffer.alloc(9); b[0] = top | 27; b.writeBigUInt64BE(BigInt(n), 1); return b;
}

/** Minimal CBOR encoder: ints, byte strings, text, arrays, Maps / plain objects, true/false/null. */
export function encodeCbor(v) {
  if (v === false) return Buffer.from([0xf4]);
  if (v === true) return Buffer.from([0xf5]);
  if (v === null) return Buffer.from([0xf6]);
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new Error('encodeCbor: integers only');
    return v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v);
  }
  if (typeof v === 'string') { const s = Buffer.from(v, 'utf8'); return Buffer.concat([cborHead(3, s.length), s]); }
  if (v instanceof Uint8Array) return Buffer.concat([cborHead(2, v.length), Buffer.from(v)]);
  if (Array.isArray(v)) return Buffer.concat([cborHead(4, v.length), ...v.map(encodeCbor)]);
  const entries = v instanceof Map ? [...v.entries()] : Object.entries(v);
  return Buffer.concat([cborHead(5, entries.length), ...entries.flatMap(([k, x]) => [encodeCbor(k), encodeCbor(x)])]);
}

/** clientDataJSON bytes. `extra` adds or overrides members (crossOrigin, topOrigin, ...). */
export function clientData({ type, challenge, origin, extra = {} }) {
  return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...extra }), 'utf8');
}

/**
 * authenticatorData bytes. With `credId` + `coseKey` (encoded CBOR) it carries attested
 * credential data; `extensions` (encoded CBOR) goes last. Flags are given as a number.
 */
export function authData({ rpId, flags, signCount = 0, credId = null, coseKey = null, extensions = null,
  aaguid = Buffer.alloc(16), rpIdHash = null }) {
  const head = Buffer.alloc(37);
  (rpIdHash ?? sha256(Buffer.from(rpId, 'utf8'))).copy(head, 0);
  head[32] = flags;
  head.writeUInt32BE(signCount, 33);
  const parts = [head];
  if (credId) {
    const len = Buffer.alloc(2);
    len.writeUInt16BE(credId.length, 0);
    parts.push(aaguid, len, credId, coseKey);
  }
  if (extensions) parts.push(extensions);
  return Buffer.concat(parts);
}

/** COSE_Key map for a node:crypto public key: EC2 P-256 (alg -7) or RSA (alg -257). */
export function coseKeyOf(publicKey, alg) {
  const jwk = publicKey.export({ format: 'jwk' });
  if (alg === -7) return new Map([[1, 2], [3, -7], [-1, 1], [-2, fromB64url(jwk.x)], [-3, fromB64url(jwk.y)]]);
  return new Map([[1, 3], [3, -257], [-1, fromB64url(jwk.n)], [-2, fromB64url(jwk.e)]]);
}

export function makeKeyPair(alg, { modulusLength = 2048 } = {}) {
  return alg === -7
    ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
    : crypto.generateKeyPairSync('rsa', { modulusLength });
}

/** Sign authData || sha256(clientDataJSON) the way an authenticator does. */
export function signAssertion(privateKey, alg, authenticatorData, clientDataJSON, { sigFormat = 'der' } = {}) {
  const data = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
  if (alg === -7) return crypto.sign('sha256', data, { key: privateKey, dsaEncoding: sigFormat === 'raw' ? 'ieee-p1363' : 'der' });
  return crypto.sign('sha256', data, { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING });
}

/**
 * A fake platform authenticator holding one credential.
 *
 *   const fa = createFakeAuthenticator({ alg: -7, rpId: 'api.example.test', origin: 'https://api.example.test' });
 *   const reg = fa.register({ challenge });   // { id, rawId, clientDataJSON, attestationObject } (base64url)
 *   const got = fa.assert({ challenge });     // { id, rawId, clientDataJSON, authenticatorData, signature, userHandle }
 *
 * Every knob a refusal test needs can be overridden per call (type, origin, flags, rpId,
 * signCount, userHandle, sigFormat, clientData extras, fmt/attStmt, extensions).
 */
export function createFakeAuthenticator({
  alg = -7, rpId, origin, userHandle = crypto.randomBytes(16), credId = crypto.randomBytes(16),
  keyPair = null, modulusLength = 2048, signCount = 0,
} = {}) {
  const { publicKey, privateKey } = keyPair ?? makeKeyPair(alg, { modulusLength });
  let counter = signCount;
  const cose = coseKeyOf(publicKey, alg);
  return {
    alg, publicKey, privateKey, credId, userHandle,
    credIdB64: b64url(credId),
    userHandleB64: b64url(userHandle),
    coseKey: cose,
    spkiB64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    register({
      challenge, type = 'webauthn.create', origin: o = origin, rpId: r = rpId,
      flags = FLAG.UP | FLAG.UV | FLAG.AT, signCount: sc = 0, extra = {}, fmt = 'none', attStmt = new Map(),
      coseKey = encodeCbor(cose), extensions = null, attestation = null,
    }) {
      const cd = clientData({ type, challenge, origin: o, extra });
      const ad = authData({ rpId: r, flags, signCount: sc, credId: (flags & FLAG.AT) ? credId : null, coseKey, extensions });
      const att = attestation ?? encodeCbor(new Map([['fmt', fmt], ['attStmt', attStmt], ['authData', ad]]));
      return {
        id: b64url(credId), rawId: b64url(credId), type: 'public-key',
        clientDataJSON: b64url(cd), attestationObject: b64url(att), authData: ad,
      };
    },
    assert({
      challenge, type = 'webauthn.get', origin: o = origin, rpId: r = rpId, flags = FLAG.UP | FLAG.UV,
      signCount: sc = null, extra = {}, userHandle: uh = userHandle, sigFormat = 'der', extensions = null,
    }) {
      if (sc === null) { counter = counter === 0 ? 0 : counter + 1; }
      const n = sc ?? counter;
      const cd = clientData({ type, challenge, origin: o, extra });
      const ad = authData({ rpId: r, flags, signCount: n, extensions });
      const sig = signAssertion(privateKey, alg, ad, cd, { sigFormat });
      return {
        id: b64url(credId), rawId: b64url(credId), type: 'public-key',
        clientDataJSON: b64url(cd), authenticatorData: b64url(ad), signature: b64url(sig),
        userHandle: uh === null ? null : b64url(uh),
      };
    },
  };
}
