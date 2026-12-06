/**
 * Replay and export: download a recording object, read it as SLREC2 with the
 * customer key, and check it against the Control Plane's record of it
 * (`contracts/recording/slrec-v2.md` Section 10). The platform never sees the
 * plaintext and never sees the private key.
 */

import { api } from '../../api/client';
import { unwrap } from '../../api/problem';
import { idempotencyHeader } from '../../api/idempotency';
import { parseAsciicast, type Asciicast } from '../../crypto/asciicast';
import {
  readSlrec2,
  type AnchorRecord,
  type CustomerKey,
  type ReadResult,
} from '../../crypto/slrec';
import type { RecordingResource, SignedUrl } from '../../api/types';

const OBJECT_FETCH_TIMEOUT_MS = 60_000;
const LF = 0x0a;

export interface VerifiedRecording {
  /** The Control Plane record the object was checked against. */
  record: RecordingResource;
  result: ReadResult;
}

/**
 * The object may not be presented as the recording: it is INVALID, or it does
 * not match the Control Plane record (Section 10.5).
 */
export class RecordingRejectedError extends Error {
  readonly verified: VerifiedRecording;
  constructor(verified: VerifiedRecording) {
    super('The recording object was rejected.');
    this.name = 'RecordingRejectedError';
    this.verified = verified;
  }
}

/**
 * The replay URL does not address the object version the Control Plane
 * recorded, so whatever it serves is not the recorded object.
 */
export class VersionMismatchError extends Error {
  constructor() {
    super(
      'The download URL does not address the recorded object version, so the object it serves cannot be the recorded one.',
    );
    this.name = 'VersionMismatchError';
  }
}

/** Whether the UI may present the payload, labelled per its verdicts. */
export function presentable(result: ReadResult): boolean {
  return (
    result.structure.kind !== 'invalid' &&
    result.authenticity.kind !== 'mismatch'
  );
}

export function anchorOf(record: RecordingResource): AnchorRecord {
  return {
    id: record.id,
    status: record.status,
    sizeBytes: record.sizeBytes,
    contentDigest: record.contentDigest,
    hashChainHead: record.hashChainHead,
    kid: record.kid,
    containerFormat: record.containerFormat,
  };
}

/** The payload up to and including its last LF: the complete records. */
export function completeRecords(payload: Uint8Array): Uint8Array {
  return payload.subarray(0, payload.lastIndexOf(LF) + 1);
}

function checkVersion(signed: SignedUrl, record: RecordingResource): void {
  const want = record.objectVersionId;
  if (want === undefined || want === '') return;
  let got: string | null;
  try {
    got = new URL(signed.url).searchParams.get('versionId');
  } catch {
    got = null;
  }
  if (got !== want) throw new VersionMismatchError();
}

async function fetchObjectBytes(
  signed: SignedUrl,
  timeoutMs: number,
): Promise<Uint8Array> {
  try {
    const resp = await fetch(signed.url, {
      method: signed.method,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      throw new Error(
        `Could not download the recording object (HTTP ${String(resp.status)}).`,
      );
    }
    return new Uint8Array(await resp.arrayBuffer());
  } catch (e) {
    if (
      e instanceof Error &&
      (e.name === 'TimeoutError' || e.name === 'AbortError')
    ) {
      throw new Error(
        `Recording download timed out after ${String(Math.round(timeoutMs / 1000))}s (object store unreachable).`,
        { cause: e },
      );
    }
    throw e;
  }
}

export interface ReplayOptions {
  timeoutMs?: number;
}

/**
 * Fetch the Control Plane record and the object, read the object, and check
 * it against the record. The record is fetched fresh rather than taken from a
 * list row, so the anchor is the Control Plane's current, write-once values.
 * Rejects with {@link RecordingRejectedError} for a read the UI must not
 * present.
 */
export async function verifyRecording(
  recordingId: string,
  keyring: readonly CustomerKey[],
  kind: 'replay' | 'export',
  opts?: ReplayOptions,
): Promise<VerifiedRecording & { payload: Uint8Array }> {
  const record = unwrap(
    await api.GET('/v1/recordings/{recordingId}', {
      params: { path: { recordingId } },
    }),
  );
  const params = { path: { recordingId }, header: idempotencyHeader() };
  const signed = unwrap(
    kind === 'replay'
      ? await api.POST('/v1/recordings/{recordingId}/replay', { params })
      : await api.POST('/v1/recordings/{recordingId}/export', { params }),
  );
  checkVersion(signed, record);
  const bytes = await fetchObjectBytes(
    signed,
    opts?.timeoutMs ?? OBJECT_FETCH_TIMEOUT_MS,
  );
  // A mismatch is rejected whatever the content, so the reader stops at the
  // digest: a forged object costs a hash, not a decryption.
  const result = await readSlrec2(bytes, keyring, anchorOf(record), {
    stopAtMismatch: true,
  });
  const verified = { record, result };
  const s = result.structure;
  if (
    s.kind === 'invalid' ||
    s.kind === 'unread' ||
    result.authenticity.kind === 'mismatch'
  ) {
    throw new RecordingRejectedError(verified);
  }
  return { ...verified, payload: s.bytes };
}

/**
 * Decode the payload for the player. The profile requires UTF-8 without a
 * byte-order mark (R1); a payload that breaks it still plays, decoded
 * leniently, but is reported as not conforming (R8).
 */
export function decodePayload(records: Uint8Array): Asciicast {
  const problems: string[] = [];
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      records,
    );
  } catch {
    text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(records);
    problems.push(
      'the payload is not valid UTF-8; the invalid bytes are shown as U+FFFD',
    );
  }
  if (text.startsWith('\uFEFF')) {
    problems.push('the payload starts with a byte-order mark');
    text = text.slice(1);
  }
  const cast = parseAsciicast(text);
  return { ...cast, problems: [...problems, ...cast.problems] };
}

export async function loadReplayCast(
  recordingId: string,
  keyring: readonly CustomerKey[],
  opts?: ReplayOptions,
): Promise<VerifiedRecording & { cast: Asciicast }> {
  const { payload, ...verified } = await verifyRecording(
    recordingId,
    keyring,
    'replay',
    opts,
  );
  return { ...verified, cast: decodePayload(completeRecords(payload)) };
}

export async function loadExportBytes(
  recordingId: string,
  keyring: readonly CustomerKey[],
  opts?: ReplayOptions,
): Promise<VerifiedRecording & { bytes: Uint8Array }> {
  const { payload, ...verified } = await verifyRecording(
    recordingId,
    keyring,
    'export',
    opts,
  );
  return { ...verified, bytes: completeRecords(payload) };
}

export function downloadBytes(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([bytes as BlobPart], {
    type: 'application/x-asciicast',
  });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}
