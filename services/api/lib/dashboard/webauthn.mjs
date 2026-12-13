/**
 * WebAuthn (passkey) verification on node:crypto alone (spec 2026-12-13 §3.5).
 *
 * Two ceremonies, both server-checked step by step (WebAuthn Level 2/3, §7.1 and §7.2, for
 * the parts this dashboard uses):
 *
 * - `verifyRegistration` — the `navigator.credentials.create()` result: clientDataJSON
 *   (`webauthn.create`, the live challenge, our origin, not cross-origin), the CBOR
 *   attestationObject, its authenticatorData (rpIdHash, UP, UV, attested credential data)
 *   and the COSE public key (ES256 on P-256, or RS256 with a 2048-8192 bit modulus). The
 *   attestation statement is NOT checked: we ask for `attestation: 'none'` and trust no
 *   vendor, so any `fmt` is accepted and its statement ignored.
 * - `verifyAssertion` — the `navigator.credentials.get()` result: clientDataJSON
 *   (`webauthn.get`), authenticatorData (rpIdHash, UP, UV), the user handle (must equal
 *   the stored one when present), the signature over `authData || sha256(clientDataJSON)`
 *   (ES256 in DER — raw r||s is refused — or RS256 PKCS#1 v1.5), then the signature
 *   counter. The signature is checked before the counter, so a `counter` refusal means the
 *   real key signed with a count that went backwards: a possible clone, worth a log line.
 *
 * Every refusal throws `WebAuthnError` with a short `code` and nothing else (no input
 * echoed, so an error can go to a log line as is). Codes: `input` (not base64url / bytes,
 * empty, too big), `client_data` (not a UTF-8 JSON object, token binding present), `type`,
 * `challenge`, `origin`, `cross_origin`, `cbor`, `auth_data`, `rp`, `up`, `uv`,
 * `no_credential`, `alg`, `key`, `signature`, `user_handle`, `counter`.
 *
 * Everything is bounded: inputs ≤ 16 KB, CBOR definite lengths only, nesting depth ≤ 8,
 * no read past the buffer, map keys int or text and never repeated, credential ids
 * ≤ 1023 bytes, user handles ≤ 64 bytes.
 *
 * The functions are pure (no clock, no database, no I/O): the challenge store and the
 * credential table live in passkeys.mjs and the routes.
 */
import crypto from 'node:crypto';

export const ALG_ES256 = -7;
export const ALG_RS256 = -257;
export const MAX_INPUT_BYTES = 16 * 1024;
const MAX_DEPTH = 8;
const MAX_CRED_ID_BYTES = 1023;
const MAX_USER_HANDLE_BYTES = 64;
const MIN_CHALLENGE_CHARS = 22; // 16 bytes in base64url
const RSA_MIN_BITS = 2048;
const RSA_MAX_BITS = 8192;
const MAX_RSA_EXPONENT_BYTES = 8;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;
const FLAG_AT = 0x40;
const FLAG_ED = 0x80;

export class WebAuthnError extends Error {
  constructor(code) {
    super(code);
    this.name = 'WebAuthnError';
    this.code = code;
  }
}

const fail = (code) => { throw new WebAuthnError(code); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const utf8 = new TextDecoder('utf-8', { fatal: true });
const asBuffer = (u8) => (Buffer.isBuffer(u8) ? u8 : Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength));
const isBytes = (v, len) => Buffer.isBuffer(v) && v.length === len;
const isAbsent = (v) => v === null || v === undefined || v === '' || (v instanceof Uint8Array && v.length === 0);
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Bytes from a base64url string (strict: no padding, no other alphabet, canonical) or a
 * Uint8Array. Refuses empty and anything over `max` bytes. Throws `code` (default `input`).
 */
export function toBytes(v, { max = MAX_INPUT_BYTES, code = 'input' } = {}) {
  let buf;
  if (v instanceof Uint8Array) {
    buf = asBuffer(v);
  } else if (typeof v === 'string') {
    if (v.length === 0 || v.length > Math.ceil((max * 4) / 3) || !B64URL_RE.test(v)) fail(code);
    buf = Buffer.from(v, 'base64url');
    if (buf.toString('base64url') !== v) fail(code);
  } else {
    fail(code);
  }
  if (buf.length === 0 || buf.length > max) fail(code);
  return buf;
}

/**
 * Minimal CBOR decoder (RFC 8949): major types 0-5 and 7 for false/true/null only;
 * definite lengths only; no tags, floats or other simple values; nesting depth ≤ 8;
 * map keys are integers or text and never repeated; text must be valid UTF-8.
 * Returns `{ value, length }` (bytes used). `exact: true` refuses trailing bytes.
 * Byte strings come back as Buffer copies, maps as Map.
 */
export function decodeCbor(input, { exact = false } = {}) {
  if (!(input instanceof Uint8Array)) fail('cbor');
  const buf = asBuffer(input);
  let i = 0;
  const need = (n) => { if (n > buf.length - i) fail('cbor'); };
  const arg = (ai) => {
    if (ai < 24) return ai;
    if (ai === 24) { need(1); return buf[i++]; }
    if (ai === 25) { need(2); const v = buf.readUInt16BE(i); i += 2; return v; }
    if (ai === 26) { need(4); const v = buf.readUInt32BE(i); i += 4; return v; }
    if (ai === 27) {
      need(8);
      const v = buf.readBigUInt64BE(i);
      i += 8;
      if (v > MAX_SAFE) fail('cbor');
      return Number(v);
    }
    return fail('cbor'); // 28-30 reserved, 31 indefinite length
  };
  const item = (depth) => {
    if (depth > MAX_DEPTH) fail('cbor');
    need(1);
    const head = buf[i++];
    const mt = head >> 5;
    const ai = head & 0x1f;
    switch (mt) {
      case 0: return arg(ai);
      case 1: return -1 - arg(ai);
      case 2: {
        const n = arg(ai);
        need(n);
        const v = Buffer.from(buf.subarray(i, i + n));
        i += n;
        return v;
      }
      case 3: {
        const n = arg(ai);
        need(n);
        let s;
        try { s = utf8.decode(buf.subarray(i, i + n)); } catch { fail('cbor'); }
        i += n;
        return s;
      }
      case 4: {
        const n = arg(ai);
        need(n); // every element takes at least one byte
        const a = [];
        for (let k = 0; k < n; k++) a.push(item(depth + 1));
        return a;
      }
      case 5: {
        const n = arg(ai);
        if (n > (buf.length - i) / 2) fail('cbor'); // a key and a value, at least one byte each
        const m = new Map();
        for (let k = 0; k < n; k++) {
          const key = item(depth + 1);
          if (!(typeof key === 'string' || Number.isInteger(key)) || m.has(key)) fail('cbor');
          m.set(key, item(depth + 1));
        }
        return m;
      }
      case 7:
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22) return null;
        return fail('cbor');
      default:
        return fail('cbor'); // 6: tags
    }
  };
  const value = item(0);
  if (exact && i !== buf.length) fail('cbor');
  return { value, length: i };
}

/**
 * authenticatorData (WebAuthn §6.1): rpIdHash (32), flags (1), signCount (4, big-endian),
 * then attested credential data when AT is set (aaguid 16, credIdLen 2, credId, COSE key)
 * and an extensions map when ED is set. Anything after those is refused.
 * Returns `{ rpIdHash, flags: { up, uv, be, bs, at, ed }, signCount, aaguid?, credId?,
 * cosePublicKey?, extensions? }`.
 */
export function parseAuthData(input) {
  if (!(input instanceof Uint8Array)) fail('auth_data');
  const buf = asBuffer(input);
  if (buf.length < 37 || buf.length > MAX_INPUT_BYTES) fail('auth_data');
  const f = buf[32];
  const flags = {
    up: (f & FLAG_UP) !== 0, uv: (f & FLAG_UV) !== 0, be: (f & FLAG_BE) !== 0,
    bs: (f & FLAG_BS) !== 0, at: (f & FLAG_AT) !== 0, ed: (f & FLAG_ED) !== 0,
  };
  if (flags.bs && !flags.be) fail('auth_data'); // backed up but not backup-eligible (L3 §6.1)
  const out = { rpIdHash: Buffer.from(buf.subarray(0, 32)), flags, signCount: buf.readUInt32BE(33) };
  let i = 37;
  if (flags.at) {
    if (buf.length - i < 18) fail('auth_data');
    out.aaguid = Buffer.from(buf.subarray(37, 53));
    const n = buf.readUInt16BE(53);
    i = 55;
    if (n < 1 || n > MAX_CRED_ID_BYTES || n > buf.length - i) fail('auth_data');
    out.credId = Buffer.from(buf.subarray(i, i + n));
    i += n;
    const cose = decodeCbor(buf.subarray(i));
    if (!(cose.value instanceof Map)) fail('auth_data');
    out.cosePublicKey = cose.value;
    i += cose.length;
  }
  if (flags.ed) {
    if (i >= buf.length) fail('auth_data');
    const ext = decodeCbor(buf.subarray(i), { exact: true });
    if (!(ext.value instanceof Map)) fail('auth_data');
    out.extensions = ext.value;
    i = buf.length;
  }
  if (i !== buf.length) fail('auth_data');
  return out;
}

/**
 * COSE_Key map → `{ alg, key }` (a public KeyObject). Labels: 1 kty, 3 alg, -1 crv / n,
 * -2 x / e, -3 y. ES256: kty 2, alg -7, crv 1 (P-256), x and y 32 bytes each, point on
 * the curve (checked by the JWK import). RS256: kty 3, alg -257, modulus 2048-8192 bits.
 * An algorithm we do not offer → `alg`; a malformed key → `key`.
 */
export function coseToKey(cose) {
  if (!(cose instanceof Map)) fail('key');
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (alg === ALG_ES256 && kty === 2) {
    const x = cose.get(-2);
    const y = cose.get(-3);
    if (cose.get(-1) !== 1 || !isBytes(x, 32) || !isBytes(y, 32)) fail('key');
    let key;
    try {
      key = crypto.createPublicKey({
        key: { kty: 'EC', crv: 'P-256', x: x.toString('base64url'), y: y.toString('base64url') }, format: 'jwk',
      });
    } catch { fail('key'); }
    return { alg, key };
  }
  if (alg === ALG_RS256 && kty === 3) {
    const n = cose.get(-1);
    const e = cose.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length === 0 || e.length === 0
      || n.length > RSA_MAX_BITS / 8 + 1 || e.length > MAX_RSA_EXPONENT_BYTES) fail('key');
    let key;
    try {
      key = crypto.createPublicKey({
        key: { kty: 'RSA', n: n.toString('base64url'), e: e.toString('base64url') }, format: 'jwk',
      });
    } catch { fail('key'); }
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
    if (bits < RSA_MIN_BITS || bits > RSA_MAX_BITS) fail('key');
    return { alg, key };
  }
  return fail('alg');
}

/**
 * Is `got` the live challenge? Both base64url strings; the expected one must be at
 * least 16 bytes. Compared in constant time (sha256 of each, then timingSafeEqual).
 */
export function challengeMatches(expected, got) {
  if (typeof expected !== 'string' || typeof got !== 'string') return false;
  if (expected.length < MIN_CHALLENGE_CHARS || got.length === 0) return false;
  return crypto.timingSafeEqual(sha256(expected), sha256(got));
}

/**
 * clientDataJSON (WebAuthn §5.8.1): a UTF-8 JSON object with the expected `type`, the live
 * `challenge`, exactly our `origin`, `crossOrigin` absent or false, no `topOrigin`, and no
 * token binding in use (our TLS has none). Returns the parsed object.
 */
export function checkClientData(bytes, { type, expectedChallenge, origin } = {}) {
  let cd;
  try { cd = JSON.parse(utf8.decode(bytes)); } catch { fail('client_data'); }
  if (cd === null || typeof cd !== 'object' || Array.isArray(cd)) fail('client_data');
  if (typeof type !== 'string' || cd.type !== type) fail('type');
  if (!challengeMatches(expectedChallenge, cd.challenge)) fail('challenge');
  if (typeof origin !== 'string' || origin === '' || cd.origin !== origin) fail('origin');
  if ((cd.crossOrigin !== undefined && cd.crossOrigin !== false) || cd.topOrigin !== undefined) fail('cross_origin');
  const tb = cd.tokenBinding;
  if (tb !== undefined && (tb === null || typeof tb !== 'object' || tb.status === 'present')) fail('client_data');
  return cd;
}

/** authenticatorData's rpIdHash must be sha256(rpId). */
export function checkRpIdHash(authData, rpId) {
  if (typeof rpId !== 'string' || rpId === '') fail('rp');
  if (!crypto.timingSafeEqual(authData.rpIdHash, sha256(Buffer.from(rpId, 'utf8')))) fail('rp');
}

/** User present and user verified (we always ask for `userVerification: 'required'`). */
export function checkUserFlags(flags) {
  if (!flags.up) fail('up');
  if (!flags.uv) fail('uv');
}

/**
 * Signature counter (WebAuthn §7.2 step 21): when the stored or the new count is non-zero,
 * the new one must be greater. Both zero (synced passkeys never count) passes.
 */
export function checkCounter(stored, next) {
  const isCount = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff;
  if (!isCount(stored) || !isCount(next)) fail('counter');
  if ((stored !== 0 || next !== 0) && next <= stored) fail('counter');
}

/**
 * The stored public key: SPKI DER as base64 (what `verifyRegistration` returns), SPKI
 * bytes, or a public KeyObject.
 */
export function importPublicKey(publicKey) {
  let key = null;
  try {
    if (publicKey instanceof crypto.KeyObject) {
      key = publicKey;
    } else if (typeof publicKey === 'string' && publicKey.length <= MAX_INPUT_BYTES && B64_RE.test(publicKey)) {
      key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    } else if (publicKey instanceof Uint8Array && publicKey.length > 0 && publicKey.length <= MAX_INPUT_BYTES) {
      key = crypto.createPublicKey({ key: Buffer.from(publicKey), format: 'der', type: 'spki' });
    }
  } catch { key = null; }
  if (!key || key.type !== 'public') fail('key');
  return key;
}

/** The algorithm stored with a credential must fit its key: -7 ↔ EC P-256, -257 ↔ RSA. */
export function checkKeyAlg(key, alg) {
  let ok = false;
  if (alg === ALG_ES256) {
    ok = key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  } else if (alg === ALG_RS256) {
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
    ok = key.asymmetricKeyType === 'rsa' && bits >= RSA_MIN_BITS && bits <= RSA_MAX_BITS;
  }
  if (!ok) fail('alg');
}

/** An ECDSA signature in DER: SEQUENCE (short form) of two INTEGERs, 8-72 bytes. */
const isDerEcdsa = (sig) => sig.length >= 8 && sig.length <= 72 && sig[0] === 0x30 && sig[1] === sig.length - 2;

/** Verify `signature` over `data` with a key already checked by `checkKeyAlg`. */
export function verifySignature({ key, alg, data, signature }) {
  if (alg === ALG_ES256 && !isDerEcdsa(signature)) fail('signature');
  let ok = false;
  try {
    ok = crypto.verify('sha256', data, alg === ALG_ES256
      ? { key, dsaEncoding: 'der' }
      : { key, padding: crypto.constants.RSA_PKCS1_PADDING }, signature);
  } catch { ok = false; }
  if (!ok) fail('signature');
}

/** userHandle, when present (or when `required`), must equal the stored WebAuthn user id. */
export function checkUserHandle(handle, expected, required = false) {
  if (handle === null) {
    if (required) fail('user_handle');
    return;
  }
  if (isAbsent(expected)) fail('user_handle');
  const want = toBytes(expected, { max: MAX_USER_HANDLE_BYTES, code: 'user_handle' });
  if (want.length !== handle.length || !crypto.timingSafeEqual(want, handle)) fail('user_handle');
}

/**
 * Registration (WebAuthn §7.1). Inputs are base64url strings (as the browser's
 * ArrayBuffers are posted) or bytes. Returns `{ credId (base64url), publicKey (SPKI DER,
 * base64), alg, signCount }`. Whether the credential id is already stored, and burning
 * the challenge, are the caller's job.
 */
export function verifyRegistration({ clientDataJSON, attestationObject, expectedChallenge, origin, rpId } = {}) {
  const cdBytes = toBytes(clientDataJSON);
  const attBytes = toBytes(attestationObject);
  checkClientData(cdBytes, { type: 'webauthn.create', expectedChallenge, origin });
  const att = decodeCbor(attBytes, { exact: true }).value;
  if (!(att instanceof Map) || typeof att.get('fmt') !== 'string' || !(att.get('attStmt') instanceof Map)
    || !Buffer.isBuffer(att.get('authData'))) fail('cbor');
  const ad = parseAuthData(att.get('authData'));
  checkRpIdHash(ad, rpId);
  checkUserFlags(ad.flags);
  if (!ad.flags.at || !ad.credId || !ad.cosePublicKey) fail('no_credential');
  const { alg, key } = coseToKey(ad.cosePublicKey);
  return {
    credId: ad.credId.toString('base64url'),
    publicKey: key.export({ type: 'spki', format: 'der' }).toString('base64'),
    alg,
    signCount: ad.signCount,
  };
}

/**
 * Assertion (WebAuthn §7.2). `publicKey`, `alg`, `storedCount` and `expectedUserHandle`
 * come from the stored credential; the caller has already found it by credential id.
 * Returns `{ signCount }` to store. `requireUserHandle` refuses a response without one
 * (spec §3.3 only checks it "when present").
 */
export function verifyAssertion({
  clientDataJSON, authenticatorData, signature, userHandle, expectedChallenge, origin, rpId,
  publicKey, alg, storedCount, expectedUserHandle, requireUserHandle = false,
} = {}) {
  const cdBytes = toBytes(clientDataJSON);
  const adBytes = toBytes(authenticatorData);
  const sig = toBytes(signature);
  const handle = isAbsent(userHandle) ? null : toBytes(userHandle, { max: MAX_USER_HANDLE_BYTES });
  checkClientData(cdBytes, { type: 'webauthn.get', expectedChallenge, origin });
  const ad = parseAuthData(adBytes);
  checkRpIdHash(ad, rpId);
  checkUserFlags(ad.flags);
  checkUserHandle(handle, expectedUserHandle, requireUserHandle);
  const key = importPublicKey(publicKey);
  checkKeyAlg(key, alg);
  verifySignature({ key, alg, data: Buffer.concat([adBytes, sha256(cdBytes)]), signature: sig });
  checkCounter(storedCount, ad.signCount);
  return { signCount: ad.signCount };
}
