/**
 * The recipient half of RFC 9180 HPKE in base mode, for the one suite SLREC2
 * uses (`contracts/recording/slrec-v2.md` Section 6): DHKEM(P-256, HKDF-SHA256)
 * (KEM 0x0010), HKDF-SHA256 (KDF 0x0001) and AES-256-GCM (AEAD 0x0002).
 *
 * WebCrypto has ECDH, HMAC and AES-GCM but no HPKE, so the KEM and the key
 * schedule are written out here over those primitives. Nothing else is
 * implemented: no sender, no other mode or suite, no exporter, and a single
 * message at sequence number 0. It is checked against the RFC 9180 test-vector
 * entry for this suite (`hpke.test.ts`).
 *
 * The caller validates the encapsulated key's encoding before calling in
 * (Section 5.2 of the SLREC2 specification: some WebCrypto implementations
 * accept the X9.62 hybrid form, which RFC 9180 does not allow).
 */

const encoder = new TextEncoder();

const KEM_SUITE_ID = concat(encoder.encode('KEM'), u16(0x0010));
const HPKE_SUITE_ID = concat(
  encoder.encode('HPKE'),
  u16(0x0010),
  u16(0x0001),
  u16(0x0002),
);
const HPKE_V1 = encoder.encode('HPKE-v1');
const MODE_BASE = 0x00;
const HASH_LEN = 32;
const AEAD_KEY_LEN = 32;
const AEAD_NONCE_LEN = 12;

/** P-256 public keys, serialized as RFC 9180 `SerializePublicKey` does. */
export const P256_POINT_LEN = 65;

export function concat(...parts: Uint8Array[]): Uint8Array {
  return concatAll(parts);
}

/** Like `concat`, for an array too long to spread into arguments. */
export function concatAll(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function u16(n: number): Uint8Array {
  return new Uint8Array([(n >> 8) & 0xff, n & 0xff]);
}

/**
 * A standalone `ArrayBuffer` copy of a view. WebCrypto takes `BufferSource`,
 * and copying also detaches a subarray from its larger backing buffer.
 */
export function buf(view: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  // HMAC pads its key with zeros to the block size, so the HashLen zero bytes
  // RFC 5869 substitutes for an empty salt give the same result as an empty
  // key, which some WebCrypto implementations refuse to import.
  const k = await crypto.subtle.importKey(
    'raw',
    buf(key.length === 0 ? new Uint8Array(HASH_LEN) : key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, buf(data)));
}

function labeledExtract(
  suiteId: Uint8Array,
  salt: Uint8Array,
  label: string,
  ikm: Uint8Array,
): Promise<Uint8Array> {
  return hmac(salt, concat(HPKE_V1, suiteId, encoder.encode(label), ikm));
}

async function labeledExpand(
  suiteId: Uint8Array,
  prk: Uint8Array,
  label: string,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const labeledInfo = concat(
    u16(length),
    HPKE_V1,
    suiteId,
    encoder.encode(label),
    info,
  );
  const out = new Uint8Array(length);
  let t: Uint8Array = new Uint8Array(0);
  for (let i = 1, off = 0; off < length; i++) {
    t = await hmac(prk, concat(t, labeledInfo, new Uint8Array([i])));
    out.set(t.subarray(0, Math.min(t.length, length - off)), off);
    off += t.length;
  }
  return out;
}

export interface RecipientContext {
  sharedSecret: Uint8Array;
  key: Uint8Array;
  baseNonce: Uint8Array;
}

/**
 * `ExtractAndExpand` of DHKEM(P-256) followed by the base-mode key schedule,
 * from the raw Diffie-Hellman output `dh` (the 32-byte x-coordinate).
 * `kem_context = enc || pkRm`.
 */
export async function keySchedule(
  dh: Uint8Array,
  enc: Uint8Array,
  pkRm: Uint8Array,
  info: Uint8Array,
): Promise<RecipientContext> {
  const empty = new Uint8Array(0);
  const eaePrk = await labeledExtract(KEM_SUITE_ID, empty, 'eae_prk', dh);
  const sharedSecret = await labeledExpand(
    KEM_SUITE_ID,
    eaePrk,
    'shared_secret',
    concat(enc, pkRm),
    HASH_LEN,
  );
  const pskIdHash = await labeledExtract(
    HPKE_SUITE_ID,
    empty,
    'psk_id_hash',
    empty,
  );
  const infoHash = await labeledExtract(
    HPKE_SUITE_ID,
    empty,
    'info_hash',
    info,
  );
  const context = concat(new Uint8Array([MODE_BASE]), pskIdHash, infoHash);
  const secret = await labeledExtract(
    HPKE_SUITE_ID,
    sharedSecret,
    'secret',
    empty,
  );
  const key = await labeledExpand(
    HPKE_SUITE_ID,
    secret,
    'key',
    context,
    AEAD_KEY_LEN,
  );
  const baseNonce = await labeledExpand(
    HPKE_SUITE_ID,
    secret,
    'base_nonce',
    context,
    AEAD_NONCE_LEN,
  );
  return { sharedSecret, key, baseNonce };
}

/**
 * `SetupBaseR(enc, skR, info)`: `Decap` then the key schedule.
 *
 * `pkRm` is `SerializePublicKey(pkR)`, the 65-byte uncompressed point of the
 * recipient key. A non-extractable WebCrypto private key cannot reveal it, so
 * the caller supplies it. Rejects when `enc` is not a valid P-256 point.
 */
export async function setupBaseR(
  enc: Uint8Array,
  skR: CryptoKey,
  pkRm: Uint8Array,
  info: Uint8Array,
): Promise<RecipientContext> {
  const pkE = await crypto.subtle.importKey(
    'raw',
    buf(enc),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const dh = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: pkE }, skR, 256),
  );
  return keySchedule(dh, enc, pkRm, info);
}

/**
 * Open the first (sequence number 0) message of a recipient context. The
 * nonce for sequence 0 is `base_nonce` itself. Rejects when the ciphertext
 * does not authenticate.
 */
export async function openFirst(
  ctx: RecipientContext,
  aad: Uint8Array,
  ct: Uint8Array,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    buf(ctx.key),
    'AES-GCM',
    false,
    ['decrypt'],
  );
  return new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: buf(ctx.baseNonce),
        additionalData: buf(aad),
        tagLength: 128,
      },
      key,
      buf(ct),
    ),
  );
}
