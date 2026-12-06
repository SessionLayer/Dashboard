import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  anchorFor,
  asciicastPayload,
  generateCustomerKeypair,
  sealRecording,
  type CustomerKeypair,
} from '../test/recordingFixture';
import {
  CustomerKeyError,
  frameAad,
  frameNonce,
  headerRecordingId,
  importCustomerKey,
  kidOfSpki,
  MAX_OBJECT_LEN,
  readSlrec2,
  toHex,
  type CustomerKey,
} from './slrec';

const RID = '6f1c3a52-9b0e-4d7a-8c11-2f4e5d6a7b8c';
const CAST = asciicastPayload(RID, [
  [0.1, 'o', '$ whoami\r\n'],
  [0.2, 'i', 'ls\r'],
  [0.4, 'm', '{"type":"file-transfer","operation":"read","path":"/etc/hosts"}'],
]);

let pair: CustomerKeypair;
let key: CustomerKey;

beforeAll(async () => {
  pair = await generateCustomerKeypair();
  key = await importCustomerKey(pair.privateKeyPem);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** `n` DATA frames of 1 byte each, the last one an LF. */
function bytePayload(n: number): string {
  return `${'x'.repeat(n - 1)}\n`;
}

describe('SLREC2 reader', () => {
  it('reads a COMPLETE object and authenticates it against its record', async () => {
    const object = await sealRecording(pair.point, CAST, {
      chunkSizes: [10, 7],
    });
    const record = {
      id: RID,
      ...(await anchorFor(object, CAST, pair.point)),
    };
    const r = await readSlrec2(object, [key], record);
    expect(r.authenticity).toEqual({ kind: 'anchored' });
    expect(r.authenticated).toBe(true);
    expect(r.structure.kind).toBe('complete');
    if (r.structure.kind !== 'complete') return;
    expect(new TextDecoder().decode(r.structure.bytes)).toBe(CAST);
    expect(r.structure.dataFrames).toBe(3);
  });

  it('imports PEM and DER keys to the same kid, the kid of the canonical public key', async () => {
    const fromDer = await importCustomerKey(pair.pkcs8);
    expect(fromDer.kidHex).toBe(key.kidHex);
    expect(toHex(await kidOfSpki(pair.spki))).toBe(key.kidHex);
  });

  it('refuses a SEC1 private key with a conversion hint', async () => {
    const sec1 =
      '-----BEGIN EC PRIVATE KEY-----\nMHcCAQEEIA==\n-----END EC PRIVATE KEY-----\n';
    await expect(importCustomerKey(sec1)).rejects.toBeInstanceOf(
      CustomerKeyError,
    );
    await expect(importCustomerKey(sec1)).rejects.toThrow(/PKCS#8/);
  });

  it('names an SLREC1 object as the pre-1.0 format, not as damage', async () => {
    const slrec1 = new TextEncoder().encode('SLREC1\x01\x00rest');
    const r = await readSlrec2(slrec1, [key]);
    expect(r.structure).toEqual({
      kind: 'invalid',
      code: 'unsupported_format',
      slrec1: true,
    });
  });

  it('performs no ECDH when no held key has the object kid', async () => {
    const other = await generateCustomerKeypair();
    const object = await sealRecording(other.point, CAST);
    const derive = vi.spyOn(crypto.subtle, 'deriveBits');
    const r = await readSlrec2(object, [key]);
    expect(r.structure).toMatchObject({ kind: 'invalid', code: 'unknown_key' });
    expect(r.kidHex).toBe(toHex(await kidOfSpki(other.spki)));
    expect(derive).not.toHaveBeenCalled();
  });

  it('uses only the key the kid selects, however many it holds', async () => {
    const other = await importCustomerKey(
      (await generateCustomerKeypair()).privateKeyPem,
    );
    const object = await sealRecording(pair.point, CAST);
    const derive = vi.spyOn(crypto.subtle, 'deriveBits');
    const r = await readSlrec2(object, [other, key]);
    expect(r.structure.kind).toBe('complete');
    expect(derive).toHaveBeenCalledTimes(1);
    expect(derive.mock.calls[0]?.[1]).toBe(key.privateKey);
  });

  it('reports the kid of an object it cannot open', async () => {
    const object = await sealRecording(pair.point, CAST);
    object[6] = 0x02;
    const r = await readSlrec2(object, [key]);
    expect(r.structure).toMatchObject({ code: 'unsupported_alg' });
    expect(r.kidHex).toBe(key.kidHex);
  });

  it('stops at a digest mismatch when asked, without decrypting', async () => {
    const object = await sealRecording(pair.point, CAST);
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    const r = await readSlrec2(
      object,
      [key],
      {
        id: RID,
        status: 'finalized',
        sizeBytes: object.length,
        contentDigest: `sha256:${'0'.repeat(64)}`,
      },
      { stopAtMismatch: true },
    );
    expect(r.structure).toEqual({ kind: 'unread' });
    expect(r.authenticity).toEqual({
      kind: 'mismatch',
      field: 'content_digest',
    });
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('reports a header record nested past the parser limit as limit_exceeded', async () => {
    const deep = `${'{"a":'.repeat(600)}1${'}'.repeat(600)}\n`;
    const object = await sealRecording(pair.point, deep);
    const record = { id: RID, ...(await anchorFor(object, deep, pair.point)) };
    const r = await readSlrec2(object, [key], record);
    expect(r.structure).toMatchObject({
      kind: 'invalid',
      code: 'limit_exceeded',
    });
  });

  it('reports limit_exceeded for an object over 2^38 bytes', async () => {
    const object = new Uint8Array(8);
    Object.defineProperty(object, 'length', { value: MAX_OBJECT_LEN + 1 });
    const r = await readSlrec2(object, [key]);
    expect(r.structure).toMatchObject({
      kind: 'invalid',
      code: 'limit_exceeded',
    });
  });

  it('checks the digest before decrypting anything', async () => {
    const object = await sealRecording(pair.point, CAST);
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    const digest = vi.spyOn(crypto.subtle, 'digest');
    await readSlrec2(object, [key], {
      id: RID,
      status: 'finalized',
      sizeBytes: object.length,
      contentDigest: `sha256:${'0'.repeat(64)}`,
    });
    const firstDecrypt = decrypt.mock.invocationCallOrder[0] ?? Infinity;
    const firstDigest = digest.mock.invocationCallOrder[0] ?? Infinity;
    expect(firstDigest).toBeLessThan(firstDecrypt);
  });

  it('labels a truncated upload INCOMPLETE and keeps only what decrypted', async () => {
    const object = await sealRecording(pair.point, CAST, {
      chunkSizes: [10],
      omitFinal: true,
    });
    const r = await readSlrec2(object.subarray(0, object.length - 3), [key]);
    expect(r.structure).toMatchObject({
      kind: 'incomplete',
      reason: 'partial_frame',
      dataFrames: 1,
    });
    expect(r.authenticated).toBe(false);
  });

  it('reads a single DATA frame of exactly 2^20 bytes', async () => {
    const big = `${'y'.repeat(2 ** 20 - 1)}\n`;
    const object = await sealRecording(pair.point, big, {
      framePtMax: 2 ** 20,
    });
    const r = await readSlrec2(object, [key]);
    expect(r.structure).toMatchObject({ kind: 'complete', dataFrames: 1 });
  });

  it.each([
    ['at the frame-count bound', 65553, 'complete'],
    ['one frame over the bound', 65554, 'invalid'],
  ])(
    'enforces the frame-count bound: %s',
    async (_label, frames, kind) => {
      const object = await sealRecording(pair.point, bytePayload(frames), {
        chunkSizes: Array<number>(frames).fill(1),
      });
      const r = await readSlrec2(object, [key]);
      expect(r.structure.kind).toBe(kind);
      if (r.structure.kind === 'invalid') {
        expect(r.structure).toMatchObject({
          code: 'malformed_frame',
          frameIndex: 65553,
        });
      }
    },
    180_000,
  );

  it('accepts full frames plus the whole flush allowance', async () => {
    const sizes = [4096, 4096, 4096, ...Array<number>(65536).fill(1), 5];
    const total = sizes.reduce((a, b) => a + b, 0);
    const object = await sealRecording(pair.point, bytePayload(total), {
      chunkSizes: sizes,
    });
    const r = await readSlrec2(object, [key]);
    expect(r.structure).toMatchObject({
      kind: 'complete',
      dataFrames: sizes.length,
    });
  }, 180_000);
});

describe('frame nonce and AAD (Section 7.3)', () => {
  it.each([0, 255, 256, 65536, 2 ** 32, 2 ** 34 - 1])('index %i', (i) => {
    const idx = BigInt(i).toString(16).padStart(16, '0');
    expect(toHex(frameNonce(i, 1))).toBe(`000000${idx}01`);
    expect(toHex(frameAad(i, 0))).toBe(`${idx}00`);
  });
});

describe('header record recording ID (R3)', () => {
  const enc = (s: string) => new TextEncoder().encode(s);

  it('reads sessionlayer.recording_id from the first record', () => {
    expect(headerRecordingId(enc(CAST))).toBe(RID);
  });

  it('rejects a duplicate member name, which JSON.parse would hide', () => {
    const dup = `{"version":2,"sessionlayer":{"recording_id":"other","recording_id":"${RID}"}}\n`;
    expect(
      (JSON.parse(dup) as { sessionlayer: { recording_id: string } })
        .sessionlayer.recording_id,
    ).toBe(RID);
    expect(headerRecordingId(enc(dup))).toBeUndefined();
  });

  it('treats an escaped duplicate name as the same name', () => {
    const dup = `{"sessionlayer":{"recording_id":"a","recording\\u005fid":"${RID}"}}\n`;
    expect(headerRecordingId(enc(dup))).toBeUndefined();
  });

  it('needs the first record to be complete', () => {
    expect(headerRecordingId(enc('{"sessionlayer":{}'))).toBeUndefined();
  });
});
