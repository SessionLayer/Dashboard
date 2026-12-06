/**
 * The payload of an SLREC2 recording: asciicast v2 under the profile of
 * `contracts/recording/slrec-v2.md` Section 12. File transfers and forwarded
 * channels surface as `m` markers whose data is a JSON object (12.3).
 */

import { parseStrictJson } from './strictJson';

export type EventCode = 'o' | 'i' | 'r' | 'm';

export interface AsciicastHeader {
  version: number;
  width: number;
  height: number;
  timestamp?: number;
  title?: string;
}

export interface CastEvent {
  time: number;
  code: EventCode;
  data: string;
}

export interface Marker {
  time: number;
  label: string;
}

export interface Asciicast {
  header: AsciicastHeader;
  events: CastEvent[];
  markers: Marker[];
  duration: number;
  /**
   * Records that break the payload profile (R8), by 1-based record number.
   * A payload with any is not conforming; the records around them still play.
   */
  problems: string[];
}

const CODES = new Set<EventCode>(['o', 'i', 'r', 'm']);

function isCode(value: unknown): value is EventCode {
  return typeof value === 'string' && CODES.has(value as EventCode);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** A readable label for a marker (12.3); unknown types fall back to the raw data. */
export function markerLabel(data: string): string {
  let m: unknown;
  try {
    m = JSON.parse(data);
  } catch {
    return data;
  }
  if (typeof m !== 'object' || m === null) return data;
  const r = m as Record<string, unknown>;
  const str = (k: string) => (typeof r[k] === 'string' ? r[k] : '');
  const type = str('type');
  if (type === 'file-transfer') {
    const size =
      typeof r.size === 'number' && r.size > 0
        ? ` (${String(r.size)} bytes)`
        : '';
    return `${str('operation')} ${str('path')}${size}`.trim();
  }
  if (/^(port|x11)_forward\.(opened|closed)$/.test(type)) {
    return `${type} ${str('target')}`.trim();
  }
  return type !== '' ? type : data;
}

/**
 * Parse the complete records of a payload. Bytes after the last LF are a
 * partial record and must not be passed in (Section 8).
 */
export function parseAsciicast(text: string): Asciicast {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const problems: string[] = [];
  const header: AsciicastHeader = { version: 2, width: 80, height: 24 };
  // A TRUNCATED or INCOMPLETE payload may hold no complete record at all (R5).
  if (lines.length === 0) {
    return { header, events: [], markers: [], duration: 0, problems };
  }
  let raw: unknown;
  try {
    raw = parseStrictJson(lines[0] ?? '');
  } catch (e) {
    problems.push(
      `record 1: the header is not valid JSON${e instanceof Error ? ` (${e.message})` : ''}`,
    );
  }
  if (raw !== undefined) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      problems.push('record 1: the header is not a JSON object');
    } else {
      const h = raw as Record<string, unknown>;
      if (h.version !== 2) problems.push('record 1: version is not 2');
      if (isPositiveInt(h.width)) header.width = h.width;
      else problems.push('record 1: width is not a positive integer');
      if (isPositiveInt(h.height)) header.height = h.height;
      else problems.push('record 1: height is not a positive integer');
      if (typeof h.timestamp === 'number') header.timestamp = h.timestamp;
      if (typeof h.title === 'string') header.title = h.title;
      const sl = h.sessionlayer;
      if (
        typeof sl !== 'object' ||
        sl === null ||
        typeof (sl as Record<string, unknown>).recording_id !== 'string'
      ) {
        problems.push('record 1: no sessionlayer.recording_id');
      }
    }
  }

  const events: CastEvent[] = [];
  const markers: Marker[] = [];
  let last = 0;
  for (let i = 1; i < lines.length; i++) {
    const n = i + 1;
    let tuple: unknown;
    try {
      tuple = JSON.parse(lines[i] ?? '');
    } catch {
      problems.push(`record ${String(n)}: not valid JSON`);
      continue;
    }
    if (!Array.isArray(tuple) || tuple.length !== 3) {
      problems.push(`record ${String(n)}: not a [time, code, data] event`);
      continue;
    }
    const [time, code, data] = tuple as [unknown, unknown, unknown];
    if (
      typeof time !== 'number' ||
      time < 0 ||
      typeof code !== 'string' ||
      typeof data !== 'string'
    ) {
      problems.push(`record ${String(n)}: not a [time, code, data] event`);
      continue;
    }
    if (time < last) {
      problems.push(`record ${String(n)}: time goes backwards`);
    }
    last = Math.max(last, time);
    // R7: an event code this player does not know is ignored.
    if (!isCode(code)) continue;
    events.push({ time, code, data });
    if (code === 'm') markers.push({ time, label: markerLabel(data) });
  }

  const duration =
    events.length > 0 ? (events[events.length - 1]?.time ?? 0) : 0;
  return { header, events, markers, duration, problems };
}
