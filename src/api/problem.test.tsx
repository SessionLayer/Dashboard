import { act, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ProblemAlert } from '../ui';
import { PROBLEM_TYPE, ProblemError, type ProblemDetails } from './problem';
import { useIdempotencyKey } from './useIdempotencyKey';

function problem(status: number, type?: string): ProblemError {
  // The schema defaults `type`, so it is typed as present; on the wire it
  // may be absent, which is what an undefined `type` here stands for.
  const body = { status, title: 'Unprocessable Entity', detail: 'detail' };
  return new ProblemError(
    status,
    (type === undefined ? body : { ...body, type }) as ProblemDetails,
  );
}

describe('ProblemError problem types', () => {
  it('treats an absent type as about:blank', () => {
    expect(problem(404).type).toBe('about:blank');
  });

  it('recognises the catalog types only together with their status', () => {
    expect(problem(422, PROBLEM_TYPE.validationError).isValidationError).toBe(
      true,
    );
    expect(problem(400, PROBLEM_TYPE.validationError).isValidationError).toBe(
      false,
    );
    expect(
      problem(422, PROBLEM_TYPE.idempotencyKeyConflict)
        .isIdempotencyKeyConflict,
    ).toBe(true);
  });

  it('treats an unrecognised type as about:blank, not as a catalog type', () => {
    const p = problem(422, 'https://docs.sessionlayer.example/problems/x');
    expect(p.isValidationError).toBe(false);
    expect(p.isIdempotencyKeyConflict).toBe(false);
  });

  it('explains an idempotency-key conflict instead of echoing its title', () => {
    render(
      <ProblemAlert
        error={problem(422, PROBLEM_TYPE.idempotencyKeyConflict)}
      />,
    );
    expect(
      screen.getByText('Already submitted as a different request'),
    ).toBeInTheDocument();
    expect(screen.getByText(/nothing was repeated/)).toBeInTheDocument();
  });
});

describe('useIdempotencyKey', () => {
  it('takes a new key after a client error, so a corrected retry is a new request', () => {
    const { result } = renderHook(() => useIdempotencyKey());
    const first = result.current.header()['Idempotency-Key'];
    act(() => {
      result.current.settle(problem(422, PROBLEM_TYPE.validationError));
    });
    expect(result.current.header()['Idempotency-Key']).not.toBe(first);
  });

  it('keeps the key when the outcome is in doubt', () => {
    const { result } = renderHook(() => useIdempotencyKey());
    const first = result.current.header()['Idempotency-Key'];
    act(() => {
      result.current.settle(problem(504));
      result.current.settle(new TypeError('Failed to fetch'));
    });
    expect(result.current.header()['Idempotency-Key']).toBe(first);
  });
});
