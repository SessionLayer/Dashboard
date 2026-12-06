/**
 * Reader for SLREC2, the container the Gateway seals session recordings in
 * (`contracts/recording/slrec-v2.md`, vendored under `recording/`). Section
 * numbers below refer to that specification.
 *
 * A read produces two independent verdicts (Section 10.2):
 * - **structure**: COMPLETE, TRUNCATED, INCOMPLETE or INVALID(code), from the
 *   bytes alone;
 * - **authenticity**: whether the bytes are the ones the Control Plane
 *   recorded (`contentDigest`, `sizeBytes`, and the trailer cross-checks).
 *   Anyone holding the customer PUBLIC key can build an object that decrypts
 *   cleanly, so only ANCHORED means authenticated.
 *
 * The customer private key is imported non-extractable and is only ever used
 * for ECDH. It is never serialized, sent or stored by this module.
 *
 * SLREC1, the pre-1.0 format, is not read: 1.0 is a fresh install, and an
 * SLREC1 object is reported as `unsupported_format` (Section 14.1).
 */

import {
  buf,
  concat,
  concatAll,
  openFirst,
  P256_POINT_LEN,
  setupBaseR,
} from './hpke';
import { parseStrictJson, StrictJsonLimitError } from './strictJson';

const encoder = new TextEncoder();

const MAGIC = encoder.encode('SLREC2');
const SLREC1_MAGIC = encoder.encode('SLREC1');
const ALG_HPKE_P256 = 0x01;
const HEADER_LEN = 161;
const INFO_END = 113;
const ENC_LEN = 65;
const WRAPPED_KEY_LEN = 48;
const FRAME_HEADER_LEN = 5;
const TAG_LEN = 16;
const FRAME_PT_MAX_MIN = 4096;
const FRAME_PT_MAX_MAX = 1 << 20;
const MIN_AVG = 4096;
const FLUSH_ALLOWANCE = 65536;
const TRAILER_LEN = 49;
const FINAL_CT_LEN = TRAILER_LEN + TAG_LEN;
const TYPE_DATA = 0x00;
const TYPE_FINAL = 0x01;
const STATUS_COMPLETE = 0x00;
const STATUS_TRUNCATED = 0x01;
const LF = 0x0a;
const INFO_LABEL = encoder.encode('SessionLayer/recording/SLREC2');

/** Largest legal object, 2^38 bytes (Section 3). */
export const MAX_OBJECT_LEN = 2 ** 38;

/** The P-256 field prime. */
const P256_P = BigInt(
  '0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff',
);

/** `CANONICAL_SPKI` prefix (Section 4.2): followed by the 65-byte point. */
const SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

/** Structure error codes, Section 11.1. */
export type SlrecErrorCode =
  | 'unsupported_format'
  | 'unsupported_alg'
  | 'unsupported_flags'
  | 'malformed_header'
  | 'unknown_key'
  | 'header_auth_failed'
  | 'malformed_frame'
  | 'frame_auth_failed'
  | 'trailing_data'
  | 'malformed_trailer'
  | 'trailer_mismatch'
  | 'chain_mismatch'
  | 'limit_exceeded';

/** `MISMATCH` fields, Section 11.2. */
export type MismatchField =
  | 'container_format'
  | 'byte_len'
  | 'content_digest'
  | 'status'
  | 'hash_chain_head'
  | 'kid'
  | 'recording_id';

/** What the payload read out of an object holds. */
export interface Payload {
  /** The payload `P`, or the decrypted prefix of an INCOMPLETE object. */
  bytes: Uint8Array;
  dataFrames: number;
  /** Chain over the complete records of `bytes` (Section 8). */
  chainCount: number;
  chainHead: Uint8Array;
}

export type Structure =
  | ({ kind: 'complete' | 'truncated' } & Payload)
  /**
   * Not decrypted: the object does not match the record, and the caller asked
   * the reader to stop there, so a forged object costs a hash and not a
   * decryption (Section 10.3, "Digest first").
   */
  | { kind: 'unread' }
  | ({
      kind: 'incomplete';
      reason: 'missing_final' | 'partial_frame';
    } & Payload)
  | {
      kind: 'invalid';
      code: SlrecErrorCode;
      /** The frame index, for frame-level errors. */
      frameIndex?: number;
      /** For `unsupported_format`: the object is the pre-1.0 SLREC1 format. */
      slrec1?: boolean;
    };

export type Authenticity =
  | { kind: 'anchored' }
  | { kind: 'unanchored' }
  | { kind: 'no_anchor' }
  | { kind: 'mismatch'; field: MismatchField };

export interface ReadResult {
  structure: Structure;
  authenticity: Authenticity;
  /** True if and only if the authenticity verdict is ANCHORED. */
  authenticated: boolean;
  /** The header `kid` in lowercase hex, once the header has been read that far. */
  kidHex?: string;
}

/**
 * The Control Plane's record of a recording: the `RecordingResource` fields a
 * reader uses (Section 10.1), in the Control Plane's string formats.
 */
export interface AnchorRecord {
  id: string;
  status?: string;
  sizeBytes?: number | null;
  contentDigest?: string | null;
  hashChainHead?: string | null;
  kid?: string | null;
  containerFormat?: string | null;
}

/** A customer private key, indexed by the `kid` of its public half (10.1). */
export interface CustomerKey {
  kid: Uint8Array;
  kidHex: string;
  /** `SerializePublicKey(pkR)`: the uncompressed point. */
  publicPoint: Uint8Array;
  privateKey: CryptoKey;
}

/** Problems with a key a user supplied, before any recording is read. */
export class CustomerKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomerKeyError';
  }
}

export function toHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function startsWith(a: Uint8Array, prefix: Uint8Array): boolean {
  return (
    a.length >= prefix.length &&
    bytesEqual(a.subarray(0, prefix.length), prefix)
  );
}

function view(a: Uint8Array): DataView {
  return new DataView(a.buffer, a.byteOffset, a.byteLength);
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', buf(data)));
}

function base64UrlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '='));
  return Uint8Array.from(bin, (c) => c.codePointAt(0) ?? 0);
}

/** `CANONICAL_SPKI(Q)` for an uncompressed point (Section 4.2). */
export function canonicalSpki(point: Uint8Array): Uint8Array {
  return concat(SPKI_PREFIX, point);
}

/** `kid = SHA-256(CANONICAL_SPKI(Q))` (Section 4.3). */
export function kidOfPoint(point: Uint8Array): Promise<Uint8Array> {
  return sha256(canonicalSpki(point));
}

/**
 * The `kid` of a public key in any encoding WebCrypto accepts (for example a
 * compressed-point SPKI): the point is decoded and re-encoded canonically
 * first, never hashed as received (Section 4.2).
 */
export async function kidOfSpki(spki: Uint8Array): Promise<Uint8Array> {
  const pub = await crypto.subtle.importKey(
    'spki',
    buf(spki),
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    [],
  );
  return kidOfPoint(new Uint8Array(await crypto.subtle.exportKey('raw', pub)));
}

function stripPem(pem: string): Uint8Array {
  if (pem.includes('-----BEGIN EC PRIVATE KEY-----')) {
    throw new CustomerKeyError(
      'SEC1 "EC PRIVATE KEY" is not supported; convert to PKCS#8 (openssl pkcs8 -topk8 -nocrypt)',
    );
  }
  const m =
    /-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/.exec(pem);
  if (m?.[1] === undefined) {
    throw new CustomerKeyError('expected a PEM-encoded EC private key');
  }
  const binary = atob(m[1].replace(/\s+/g, ''));
  return Uint8Array.from(binary, (c) => c.codePointAt(0) ?? 0);
}

/**
 * Import a PKCS#8 P-256 private key (PEM text or DER bytes) for reading.
 *
 * WebCrypto does not reveal the public half of a non-extractable key, and the
 * reader needs it twice: for the `kid` that selects the key, and as `pkRm` in
 * the HPKE KEM context. So the key is imported once as extractable, its public
 * coordinates are read from a JWK export, and it is imported again
 * non-extractable for use; the extractable handle is dropped (Section 10.1).
 */
export async function importCustomerKey(
  input: string | ArrayBuffer | Uint8Array,
): Promise<CustomerKey> {
  const der =
    typeof input === 'string'
      ? stripPem(input)
      : input instanceof Uint8Array
        ? input
        : new Uint8Array(input);
  const alg = { name: 'ECDH', namedCurve: 'P-256' };
  let point: Uint8Array;
  let privateKey: CryptoKey;
  try {
    const extractable = await crypto.subtle.importKey(
      'pkcs8',
      buf(der),
      alg,
      true,
      ['deriveBits'],
    );
    const jwk = await crypto.subtle.exportKey('jwk', extractable);
    if (jwk.x === undefined || jwk.y === undefined) throw new Error('no point');
    point = concat(
      new Uint8Array([0x04]),
      base64UrlToBytes(jwk.x),
      base64UrlToBytes(jwk.y),
    );
    privateKey = await crypto.subtle.importKey('pkcs8', buf(der), alg, false, [
      'deriveBits',
    ]);
  } catch {
    throw new CustomerKeyError('not a valid PKCS#8 P-256 private key');
  }
  if (point.length !== P256_POINT_LEN) {
    throw new CustomerKeyError('not a valid PKCS#8 P-256 private key');
  }
  const kid = await kidOfPoint(point);
  return { kid, kidHex: toHex(kid), publicPoint: point, privateKey };
}

/** `nonce(index, type) = 0^3 || u64(index) || u8(type)` (Section 7.3). */
export function frameNonce(index: number, type: number): Uint8Array {
  const n = new Uint8Array(12);
  view(n).setBigUint64(3, BigInt(index));
  n[11] = type;
  return n;
}

/** `aad(index, type) = u64(index) || u8(type)` (Section 7.3). */
export function frameAad(index: number, type: number): Uint8Array {
  const a = new Uint8Array(9);
  view(a).setBigUint64(0, BigInt(index));
  a[8] = type;
  return a;
}

/** `info = "SessionLayer/recording/SLREC2" || SHA-256(header[0..113))` (6.3). */
export async function hpkeInfo(headerPrefix: Uint8Array): Promise<Uint8Array> {
  return concat(INFO_LABEL, await sha256(headerPrefix));
}

/**
 * The hash chain over the complete records of `p` (Section 8). Bytes after
 * the last LF are a partial record and are not chained.
 */
export async function hashChain(
  p: Uint8Array,
): Promise<{ count: number; head: Uint8Array }> {
  let head: Uint8Array = new Uint8Array(32);
  let count = 0;
  let start = 0;
  for (let i = p.indexOf(LF); i !== -1; i = p.indexOf(LF, start)) {
    head = await sha256(concat(head, p.subarray(start, i + 1)));
    count++;
    start = i + 1;
  }
  return { count, head };
}

function coordinateBelowP(c: Uint8Array): boolean {
  return BigInt(`0x${toHex(c)}`) < P256_P;
}

/** {@link headerRecordingId} hit the parser's nesting limit (Section 10.8). */
export const HEADER_LIMIT = Symbol('header record over the local limit');

/**
 * The first record of the payload, when it is complete: its
 * `sessionlayer.recording_id`, or undefined when that is missing, the record
 * is not valid UTF-8 JSON, or any object in it repeats a member name (R3).
 */
export function headerRecordingId(
  p: Uint8Array,
): string | undefined | typeof HEADER_LIMIT {
  const end = p.indexOf(LF);
  if (end === -1) return undefined;
  try {
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(p.subarray(0, end));
    const header = parseStrictJson(text);
    if (typeof header !== 'object' || header === null) return undefined;
    const sl = (header as Record<string, unknown>).sessionlayer;
    if (typeof sl !== 'object' || sl === null) return undefined;
    const id = (sl as Record<string, unknown>).recording_id;
    return typeof id === 'string' ? id : undefined;
  } catch (e) {
    return e instanceof StrictJsonLimitError ? HEADER_LIMIT : undefined;
  }
}

async function anchor(
  object: Uint8Array,
  record: AnchorRecord | undefined,
): Promise<Authenticity> {
  if (record === undefined) return { kind: 'unanchored' };
  if (
    record.contentDigest === undefined ||
    record.contentDigest === null ||
    record.contentDigest === ''
  ) {
    return { kind: 'no_anchor' };
  }
  if (
    record.containerFormat !== undefined &&
    record.containerFormat !== 'slrec2'
  ) {
    return { kind: 'mismatch', field: 'container_format' };
  }
  if (object.length !== record.sizeBytes) {
    return { kind: 'mismatch', field: 'byte_len' };
  }
  if (`sha256:${toHex(await sha256(object))}` !== record.contentDigest) {
    return { kind: 'mismatch', field: 'content_digest' };
  }
  return { kind: 'anchored' };
}

function nonEmpty(s: string | null | undefined): s is string {
  return s !== undefined && s !== null && s !== '';
}

/**
 * Read an SLREC2 object (Section 10.3, whose check order is normative).
 *
 * `keyring` holds the customer keys the reader may use; the one whose `kid`
 * equals the header's is used, and no other is ever tried (Section 10.4).
 * `record` is the Control Plane's record of the recording, when the caller
 * has one: without it the result is at best UNANCHORED.
 */
export async function readSlrec2(
  object: Uint8Array,
  keyring: readonly CustomerKey[],
  record?: AnchorRecord,
  opts: { stopAtMismatch?: boolean } = {},
): Promise<ReadResult> {
  // 0. Anchor: over the exact bytes held, before any decryption.
  let auth = await anchor(object, record);
  // The common header is the same for every alg, so its kid can be reported
  // even for an object this reader cannot open (Section 5.1).
  const kidHex =
    startsWith(object, MAGIC) && object.length >= 44
      ? toHex(object.subarray(12, 44))
      : undefined;
  const result = (structure: Structure): ReadResult => ({
    structure,
    authenticity: auth,
    authenticated: auth.kind === 'anchored',
    kidHex,
  });
  const invalid = (
    code: SlrecErrorCode,
    extra: { frameIndex?: number; slrec1?: boolean } = {},
  ) => result({ kind: 'invalid', code, ...extra });
  if (opts.stopAtMismatch === true && auth.kind === 'mismatch') {
    return result({ kind: 'unread' });
  }

  // 1. Size and magic.
  if (object.length > MAX_OBJECT_LEN) return invalid('limit_exceeded');
  if (!startsWith(object, MAGIC)) {
    return invalid('unsupported_format', {
      slrec1: startsWith(object, SLREC1_MAGIC),
    });
  }

  // 2. Common header.
  if (object.length < 8) return invalid('malformed_header');
  if (object[6] !== ALG_HPKE_P256) return invalid('unsupported_alg');
  if (object[7] !== 0x00) return invalid('unsupported_flags');
  if (object.length < HEADER_LEN) return invalid('malformed_header');
  const dv = view(object);
  const framePtMax = dv.getUint32(8);
  if (framePtMax < FRAME_PT_MAX_MIN || framePtMax > FRAME_PT_MAX_MAX) {
    return invalid('malformed_header');
  }
  const kid = object.subarray(12, 44);

  // 3. Key block. The 0x04 prefix and the coordinate range are checked here,
  //    not left to WebCrypto, which accepts the 0x06/0x07 hybrid form.
  if (dv.getUint16(44) !== ENC_LEN || dv.getUint16(111) !== WRAPPED_KEY_LEN) {
    return invalid('malformed_header');
  }
  const enc = object.subarray(46, 111);
  if (
    enc[0] !== 0x04 ||
    !coordinateBelowP(enc.subarray(1, 33)) ||
    !coordinateBelowP(enc.subarray(33, 65))
  ) {
    return invalid('malformed_header');
  }
  try {
    await crypto.subtle.importKey(
      'raw',
      buf(enc),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
  } catch {
    return invalid('malformed_header');
  }

  // 4. Key selection by kid, then the HPKE open. No other key is tried.
  const key = keyring.find((k) => bytesEqual(k.kid, kid));
  if (key === undefined) return invalid('unknown_key');
  let dataKey: CryptoKey;
  try {
    const ctx = await setupBaseR(
      enc,
      key.privateKey,
      key.publicPoint,
      await hpkeInfo(object.subarray(0, INFO_END)),
    );
    const raw = await openFirst(
      ctx,
      new Uint8Array(0),
      object.subarray(INFO_END, HEADER_LEN),
    );
    dataKey = await crypto.subtle.importKey('raw', buf(raw), 'AES-GCM', false, [
      'decrypt',
    ]);
  } catch {
    return invalid('header_auth_failed');
  }

  // 5. Frames.
  const parts: Uint8Array[] = [];
  let ptLen = 0;
  let pos = HEADER_LEN;
  const payload = async (): Promise<Payload> => {
    const bytes = concatAll(parts);
    const chain = await hashChain(bytes);
    return {
      bytes,
      dataFrames: parts.length,
      chainCount: chain.count,
      chainHead: chain.head,
    };
  };
  for (let i = 0; ;) {
    if (pos === object.length) {
      return result({
        kind: 'incomplete',
        reason: 'missing_final',
        ...(await payload()),
      });
    }
    if (object.length - pos < FRAME_HEADER_LEN) {
      return result({
        kind: 'incomplete',
        reason: 'partial_frame',
        ...(await payload()),
      });
    }
    const type = object[pos];
    const ctLen = dv.getUint32(pos + 1);
    if (type === TYPE_DATA) {
      if (ctLen < TAG_LEN + 1 || ctLen > framePtMax + TAG_LEN) {
        return invalid('malformed_frame', { frameIndex: i });
      }
      // The frame-count bound (7.2), before the frame is decrypted.
      if (
        i + 1 >
        Math.ceil((ptLen + ctLen - TAG_LEN) / MIN_AVG) + FLUSH_ALLOWANCE
      ) {
        return invalid('malformed_frame', { frameIndex: i });
      }
    } else if (type === TYPE_FINAL) {
      if (ctLen !== FINAL_CT_LEN) {
        return invalid('malformed_frame', { frameIndex: i });
      }
    } else {
      return invalid('malformed_frame', { frameIndex: i });
    }
    if (object.length - pos - FRAME_HEADER_LEN < ctLen) {
      return result({
        kind: 'incomplete',
        reason: 'partial_frame',
        ...(await payload()),
      });
    }
    let pt: Uint8Array;
    try {
      pt = new Uint8Array(
        await crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: buf(frameNonce(i, type)),
            additionalData: buf(frameAad(i, type)),
            tagLength: 128,
          },
          dataKey,
          buf(
            object.subarray(
              pos + FRAME_HEADER_LEN,
              pos + FRAME_HEADER_LEN + ctLen,
            ),
          ),
        ),
      );
    } catch {
      return invalid('frame_auth_failed', { frameIndex: i });
    }
    pos += FRAME_HEADER_LEN + ctLen;
    if (type === TYPE_DATA) {
      parts.push(pt);
      ptLen += pt.length;
      i++;
      continue;
    }

    // The FINAL frame, at index i.
    if (pos !== object.length) {
      return invalid('trailing_data', { frameIndex: i });
    }
    const tv = view(pt);
    const status = pt[0];
    const trailerPtLen = tv.getBigUint64(1);
    const trailerCount = tv.getBigUint64(9);
    const trailerHead = pt.subarray(17, 49);
    if (status !== STATUS_COMPLETE && status !== STATUS_TRUNCATED) {
      return invalid('malformed_trailer');
    }
    if (trailerPtLen !== BigInt(ptLen)) {
      return invalid('trailer_mismatch');
    }
    const last = parts[parts.length - 1];
    if (
      status === STATUS_COMPLETE &&
      last !== undefined &&
      last[last.length - 1] !== LF
    ) {
      return invalid('trailer_mismatch');
    }
    const p = await payload();
    if (
      BigInt(p.chainCount) !== trailerCount ||
      !bytesEqual(p.chainHead, trailerHead)
    ) {
      return invalid('chain_mismatch');
    }

    // 6. Record consistency, only when the digest matched.
    if (auth.kind === 'anchored' && record !== undefined) {
      const st = record.status;
      if (
        (st !== 'finalized' && st !== 'truncated' && st !== 'failed') ||
        (st === 'finalized' && status !== STATUS_COMPLETE) ||
        (st === 'truncated' && status !== STATUS_TRUNCATED)
      ) {
        auth = { kind: 'mismatch', field: 'status' };
      } else if (
        nonEmpty(record.hashChainHead) &&
        record.hashChainHead !== `sha256:${toHex(p.chainHead)}`
      ) {
        auth = { kind: 'mismatch', field: 'hash_chain_head' };
      } else if (nonEmpty(record.kid) && record.kid !== kidHex) {
        auth = { kind: 'mismatch', field: 'kid' };
      } else if (p.bytes.includes(LF)) {
        const id = headerRecordingId(p.bytes);
        if (id === HEADER_LIMIT) return invalid('limit_exceeded');
        if (id !== record.id) {
          auth = { kind: 'mismatch', field: 'recording_id' };
        }
      }
    }
    return result({
      kind: status === STATUS_COMPLETE ? 'complete' : 'truncated',
      ...p,
    });
  }
}
