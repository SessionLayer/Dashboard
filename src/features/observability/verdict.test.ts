import { describe, expect, it } from 'vitest';

import type { Authenticity, ReadResult, Structure } from '../../crypto/slrec';
import { describeRead as verdict } from './verdict';

const payload = {
  bytes: new Uint8Array(0),
  dataFrames: 0,
  chainCount: 0,
  chainHead: new Uint8Array(32),
};

function read(structure: Structure, authenticity: Authenticity): ReadResult {
  return {
    structure,
    authenticity,
    authenticated: authenticity.kind === 'anchored',
  };
}

describe('recording verdicts', () => {
  it('calls only an anchored object authenticated, naming the record', () => {
    const v = verdict(
      read({ kind: 'complete', ...payload }, { kind: 'anchored' }),
      'finalized',
    );
    expect(v.badges).toEqual(['AUTHENTICATED']);
    expect(v.headline).toMatch(/against the Control Plane record/);
  });

  it('never calls an unanchored object verified', () => {
    for (const a of [
      { kind: 'unanchored' },
      { kind: 'no_anchor' },
    ] as Authenticity[]) {
      const v = verdict(read({ kind: 'complete', ...payload }, a), 'finalized');
      expect(v.badges).toContain('NOT AUTHENTICATED');
      expect(v.badges).not.toContain('AUTHENTICATED');
      expect([v.headline, ...v.detail].join(' ')).not.toMatch(
        /\bverified\b|\bauthentic\b/i,
      );
    }
  });

  it('labels NO_ANCHOR when the record has no content digest', () => {
    const v = verdict(
      read({ kind: 'truncated', ...payload }, { kind: 'no_anchor' }),
      'truncated',
    );
    expect(v.badges).toEqual(['NOT AUTHENTICATED', 'NO_ANCHOR', 'TRUNCATED']);
  });

  it('says an authenticated TRUNCATED recording stopped early', () => {
    const v = verdict(
      read({ kind: 'truncated', ...payload }, { kind: 'anchored' }),
      'truncated',
    );
    expect(v.badges).toEqual(['AUTHENTICATED', 'TRUNCATED']);
    expect(v.detail.join(' ')).toMatch(/stopped before the session ended/);
  });

  it('labels an unanchored INCOMPLETE prefix not authenticated', () => {
    const v = verdict(
      read(
        { kind: 'incomplete', reason: 'partial_frame', ...payload },
        { kind: 'unanchored' },
      ),
      undefined,
    );
    expect(v.badges).toEqual(['NOT AUTHENTICATED', 'INCOMPLETE']);
    expect(v.tone).toBe('fail');
    expect(v.detail.join(' ')).toMatch(/not a complete recording/);
  });

  it('rejects a mismatch, naming the field', () => {
    const v = verdict(
      read(
        { kind: 'complete', ...payload },
        { kind: 'mismatch', field: 'content_digest' },
      ),
      'finalized',
    );
    expect(v.badges).toEqual(['REJECTED', 'NOT AUTHENTICATED']);
    expect(v.detail.join(' ')).toMatch(/mismatch: content_digest/);
  });

  it('says the CP recorded a failed upload when the digest still matches', () => {
    const v = verdict(
      read({ kind: 'complete', ...payload }, { kind: 'anchored' }),
      'failed',
    );
    expect(v.detail.join(' ')).toMatch(/recorded this upload as failed/);
  });

  it('leads with a mismatch even when the object is also unreadable', () => {
    const v = verdict(
      read(
        { kind: 'invalid', code: 'unknown_key' },
        { kind: 'mismatch', field: 'content_digest' },
      ),
      'finalized',
    );
    expect(v.badges).toEqual(['REJECTED', 'NOT AUTHENTICATED']);
    expect(v.headline).toMatch(/does not match the Control Plane record/);
    expect(v.detail.join(' ')).toMatch(/mismatch: content_digest/);
  });

  it('blames the writer, not tampering, for a malformed anchored object', () => {
    const v = verdict(
      read(
        { kind: 'invalid', code: 'malformed_frame', frameIndex: 3 },
        { kind: 'anchored' },
      ),
      'finalized',
    );
    expect(v.badges).toEqual(['REJECTED', 'AUTHENTICATED']);
    expect(v.detail.join(' ')).toMatch(/fault in the Gateway/);
    expect(v.detail.join(' ')).not.toMatch(/tamper/);
  });

  it('does not call an unsupported object tampered', () => {
    for (const code of [
      'unsupported_format',
      'unsupported_alg',
      'unsupported_flags',
    ] as const) {
      const v = verdict(
        read({ kind: 'invalid', code }, { kind: 'anchored' }),
        'finalized',
      );
      expect([v.headline, ...v.detail].join(' ')).not.toMatch(
        /tamper|corrupt|altered/i,
      );
    }
  });
});
