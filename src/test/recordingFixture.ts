/**
 * TEST-ONLY: seals a payload into an SLREC2 object
 * (`contracts/recording/slrec-v2.md`), the way the Gateway does, so UI and
 * pipeline tests can produce objects with chosen content. It shares the HPKE
 * key schedule with the reader; the reader's agreement with an independent
 * implementation is what `src/crypto/slrecConformance.test.ts` proves.
 */

import { buf, concat, concatAll, keySchedule } from '../crypto/hpke';
import {
  canonicalSpki,
  frameAad,
  frameNonce,
  hashChain,
  hpkeInfo,
  kidOfPoint,
  toHex,
} from '../crypto/slrec';

const encoder = new TextEncoder();

export interface CustomerKeypair {
  spki: Uint8Array;
  /** The uncompressed public point. */
  point: Uint8Array;
  privateKeyPem: string;
  pkcs8: Uint8Array;
}

function toPem(der: Uint8Array, label: string): string {
  let binary = '';
  for (const b of der) binary += String.fromCharCode(b);
  const b64 = btoa(binary)
    .replace(/(.{64})/g, '$1\n')
    .trimEnd();
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

export async function generateCustomerKeypair(): Promise<CustomerKeypair> {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const point = new Uint8Array(
    await crypto.subtle.exportKey('raw', kp.publicKey),
  );
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey('pkcs8', kp.privateKey),
  );
  return {
    spki: canonicalSpki(point),
    point,
    pkcs8,
    privateKeyPem: toPem(pkcs8, 'PRIVATE KEY'),
  };
}

/** An asciicast v2 payload with the SLREC2 header record (R3). */
export function asciicastPayload(
  recordingId: string,
  events: [number, string, string][],
  size: { width: number; height: number } = { width: 80, height: 24 },
): string {
  const header = JSON.stringify({
    version: 2,
    width: size.width,
    height: size.height,
    timestamp: 1700000000,
    sessionlayer: {
      recording_id: recordingId,
      session_id: '0d9e8f7a-6b5c-4d3e-8f21-0a1b2c3d4e5f',
    },
  });
  return [header, ...events.map((e) => JSON.stringify(e))]
    .map((line) => `${line}\n`)
    .join('');
}

export interface SealOptions {
  framePtMax?: number;
  /** Plaintext length of each DATA frame; the rest goes in frames of `framePtMax`. */
  chunkSizes?: number[];
  /** The trailer status; `complete` by default. */
  status?: 'complete' | 'truncated';
  /** Leave the FINAL frame off, as an interrupted upload would. */
  omitFinal?: boolean;
}

async function aesGcm(
  key: CryptoKey,
  iv: Uint8Array,
  aad: Uint8Array,
  pt: Uint8Array,
): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: buf(iv),
        additionalData: buf(aad),
        tagLength: 128,
      },
      key,
      buf(pt),
    ),
  );
}

function u16(n: number): Uint8Array {
  return new Uint8Array([(n >> 8) & 0xff, n & 0xff]);
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
}

export async function sealRecording(
  recipientPoint: Uint8Array,
  payload: Uint8Array | string,
  opts: SealOptions = {},
): Promise<Uint8Array> {
  const p = typeof payload === 'string' ? encoder.encode(payload) : payload;
  const framePtMax = opts.framePtMax ?? 4096;

  const eph = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const enc = new Uint8Array(
    await crypto.subtle.exportKey('raw', eph.publicKey),
  );
  const pkR = await crypto.subtle.importKey(
    'raw',
    buf(recipientPoint),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const dh = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: pkR },
      eph.privateKey,
      256,
    ),
  );
  const prefix = concat(
    encoder.encode('SLREC2'),
    new Uint8Array([0x01, 0x00]),
    u32(framePtMax),
    await kidOfPoint(recipientPoint),
    u16(65),
    enc,
    u16(48),
  );
  const ctx = await keySchedule(
    dh,
    enc,
    recipientPoint,
    await hpkeInfo(prefix),
  );
  const rawDataKey = crypto.getRandomValues(new Uint8Array(32));
  const hpkeKey = await crypto.subtle.importKey(
    'raw',
    buf(ctx.key),
    'AES-GCM',
    false,
    ['encrypt'],
  );
  const wrapped = await aesGcm(
    hpkeKey,
    ctx.baseNonce,
    new Uint8Array(0),
    rawDataKey,
  );
  const dataKey = await crypto.subtle.importKey(
    'raw',
    buf(rawDataKey),
    'AES-GCM',
    false,
    ['encrypt'],
  );

  const chunks: Uint8Array[] = [];
  let off = 0;
  for (const size of opts.chunkSizes ?? []) {
    chunks.push(p.subarray(off, off + size));
    off += size;
  }
  for (; off < p.length; off += framePtMax) {
    chunks.push(p.subarray(off, Math.min(p.length, off + framePtMax)));
  }

  const out: Uint8Array[] = [prefix, wrapped];
  for (const [i, chunk] of chunks.entries()) {
    const ct = await aesGcm(dataKey, frameNonce(i, 0), frameAad(i, 0), chunk);
    out.push(new Uint8Array([0x00]), u32(ct.length), ct);
  }
  if (opts.omitFinal !== true) {
    const chain = await hashChain(p);
    const trailer = new Uint8Array(49);
    const tv = new DataView(trailer.buffer);
    trailer[0] = opts.status === 'truncated' ? 0x01 : 0x00;
    tv.setBigUint64(1, BigInt(p.length));
    tv.setBigUint64(9, BigInt(chain.count));
    trailer.set(chain.head, 17);
    const n = chunks.length;
    const ct = await aesGcm(dataKey, frameNonce(n, 1), frameAad(n, 1), trailer);
    out.push(new Uint8Array([0x01]), u32(ct.length), ct);
  }
  return concatAll(out);
}

/**
 * The Control Plane's record of a sealed object, as `RecordingResource`
 * fields: what the Gateway reports at `FinalizeRecording`.
 */
export async function anchorFor(
  object: Uint8Array,
  payload: Uint8Array | string,
  recipientPoint: Uint8Array,
  status: 'finalized' | 'truncated' = 'finalized',
): Promise<{
  status: 'finalized' | 'truncated';
  sizeBytes: number;
  contentDigest: string;
  hashChainHead: string;
  kid: string;
  containerFormat: 'slrec2';
}> {
  const p = typeof payload === 'string' ? encoder.encode(payload) : payload;
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', buf(object)),
  );
  return {
    status,
    sizeBytes: object.length,
    contentDigest: `sha256:${toHex(digest)}`,
    hashChainHead: `sha256:${toHex((await hashChain(p)).head)}`,
    kid: toHex(await kidOfPoint(recipientPoint)),
    containerFormat: 'slrec2',
  };
}
