import type { BadgeTone } from '../../ui';
import type {
  Authenticity,
  MismatchField,
  ReadResult,
  SlrecErrorCode,
} from '../../crypto/slrec';
import type { VerifiedRecording } from './replay';

/**
 * How a read is put to a person (`contracts/recording/slrec-v2.md` Section
 * 10.5): it always says whether the object is authenticated, names the record
 * it was checked against, and never calls an unanchored object verified.
 */
export interface Verdict {
  tone: BadgeTone;
  badges: string[];
  headline: string;
  detail: string[];
}

const SOURCE = 'the Control Plane record';

const MISMATCH: Record<MismatchField, string> = {
  content_digest:
    'Its SHA-256 differs from the content digest the Control Plane recorded, so it is not the object the Gateway uploaded.',
  byte_len:
    'Its length differs from the size the Control Plane recorded, so it is not the object the Gateway uploaded.',
  hash_chain_head:
    'Its hash-chain head differs from the one the Control Plane recorded.',
  status:
    'Whether it is complete or truncated differs from the status the Control Plane recorded.',
  kid: 'It is sealed to a different customer key than the Control Plane recorded.',
  recording_id:
    'Its payload names a different recording, or none, so it is not filed under this recording.',
  container_format:
    'The Control Plane records a different container format for this recording.',
};

function invalidDetail(
  code: SlrecErrorCode,
  frameIndex: number | undefined,
  slrec1: boolean | undefined,
  kidHex: string | undefined,
  loadedKid: string | undefined,
  anchored: boolean,
): string {
  const at = frameIndex !== undefined ? ` at frame ${String(frameIndex)}` : '';
  // An anchored object is exactly what the Gateway reported uploading, so a
  // fault in it is the writer's, not a sign of tampering.
  const cause = anchored
    ? 'a fault in the Gateway that wrote it'
    : 'it is corrupt or was tampered with';
  switch (code) {
    case 'unsupported_format':
      return slrec1 === true
        ? 'This object is in SLREC1, the pre-1.0 recording format, which this Dashboard does not read. Read it with the 0.0.x decrypt tool.'
        : 'This object is not an SLREC2 recording (unsupported_format).';
    case 'unsupported_alg':
    case 'unsupported_flags':
      return `This recording uses an SLREC2 revision this Dashboard does not support (${code}). It needs a newer Dashboard; it is not damaged.`;
    case 'unknown_key':
      return `The loaded key does not open this recording (unknown_key). It is sealed to the key with ID ${kidHex ?? 'unknown'}${loadedKid !== undefined ? `; the loaded key's ID is ${loadedKid}` : ''}.`;
    case 'header_auth_failed':
      return `The header does not authenticate under the loaded key (header_auth_failed): ${cause}.`;
    case 'frame_auth_failed':
      return `A frame failed authentication${at} (frame_auth_failed): ${cause}.`;
    case 'trailer_mismatch':
    case 'chain_mismatch':
      return `The final frame disagrees with the content before it (${code}): ${cause}.`;
    case 'limit_exceeded':
      return 'The object is larger or deeper than this reader accepts (limit_exceeded).';
    default:
      return `The object is malformed${at} (${code}): ${cause}.`;
  }
}

function authBadges(a: Authenticity): string[] {
  switch (a.kind) {
    case 'anchored':
      return ['AUTHENTICATED'];
    case 'no_anchor':
      return ['NOT AUTHENTICATED', 'NO_ANCHOR'];
    case 'unanchored':
    case 'mismatch':
      return ['NOT AUTHENTICATED'];
  }
}

export function verdictOf(
  { result, record }: VerifiedRecording,
  loadedKid?: string,
): Verdict {
  return describeRead(result, record.status, loadedKid);
}

/**
 * Both verdicts, always (Section 10.2). A mismatch with the record leads,
 * because it is the tamper signal, whatever else is wrong with the object.
 */
export function describeRead(
  result: ReadResult,
  recordStatus: string | undefined,
  loadedKid?: string,
): Verdict {
  const s = result.structure;
  const a = result.authenticity;

  if (a.kind === 'mismatch') {
    const detail = [`${MISMATCH[a.field]} (mismatch: ${a.field})`];
    if (s.kind === 'invalid') {
      detail.push(
        `It is also unreadable: ${invalidDetail(s.code, s.frameIndex, s.slrec1, result.kidHex, undefined, false)}`,
      );
    }
    return {
      tone: 'fail',
      badges: ['REJECTED', 'NOT AUTHENTICATED'],
      headline: `The downloaded object does not match ${SOURCE} and is not shown.`,
      detail,
    };
  }

  if (s.kind === 'invalid' || s.kind === 'unread') {
    const code = s.kind === 'invalid' ? s.code : 'limit_exceeded';
    const unsupported = code.startsWith('unsupported_');
    const anchored = a.kind === 'anchored';
    return {
      tone: unsupported || code === 'unknown_key' ? 'warn' : 'fail',
      badges: ['REJECTED', ...authBadges(a)],
      headline: unsupported
        ? 'This recording cannot be read here.'
        : code === 'unknown_key'
          ? 'Wrong key for this recording.'
          : 'The recording object failed verification and is not shown.',
      detail: [
        s.kind === 'invalid'
          ? invalidDetail(
              s.code,
              s.frameIndex,
              s.slrec1,
              result.kidHex,
              loadedKid,
              anchored,
            )
          : 'The object was not read.',
        anchored
          ? `It is the object recorded in ${SOURCE}.`
          : `It is not authenticated against ${SOURCE}.`,
      ],
    };
  }

  const badges = authBadges(a);
  const detail: string[] = [];
  let headline: string;
  let tone: BadgeTone;
  if (a.kind === 'anchored') {
    tone = 'pass';
    headline = `AUTHENTICATED against ${SOURCE}: the object is exactly the one the Gateway reported uploading.`;
    if (recordStatus === 'failed') {
      detail.push(
        'The Control Plane recorded this upload as failed, but the object matches the digest the Gateway reported.',
      );
    }
  } else {
    tone = 'warn';
    headline =
      a.kind === 'no_anchor'
        ? `NOT AUTHENTICATED: ${SOURCE} has no content digest for this recording, so the object cannot be checked against it.`
        : `NOT AUTHENTICATED: there is no ${SOURCE} to check the object against.`;
    detail.push(
      'The content decrypts cleanly, but anyone holding the customer public key can produce such an object. Do not rely on it as evidence.',
    );
  }

  if (s.kind === 'truncated') {
    badges.push('TRUNCATED');
    if (tone === 'pass') tone = 'warn';
    detail.push(
      'TRUNCATED: capture stopped before the session ended. This is everything the Gateway sealed.',
    );
  } else if (s.kind === 'incomplete') {
    badges.push('INCOMPLETE');
    tone = a.kind === 'anchored' ? 'warn' : 'fail';
    detail.push(
      `INCOMPLETE: the object ends without its final frame (${s.reason}). Only the decrypted prefix is shown; it is not a complete recording.`,
    );
  }
  return { tone, badges, headline, detail };
}
