import { useRef } from 'react';

import { newIdempotencyKey } from './idempotency';
import { ProblemError } from './problem';

/**
 * One Idempotency-Key per form instance, held in a ref so a retry after a
 * dropped response reuses the SAME key (the Control Plane dedupes). Call
 * `reset()` on success, or the next create from the same mounted form would be
 * deduped as the first.
 *
 * Call `settle(error)` on failure: a 4xx is a definitive refusal, and resending
 * a corrected body under the old key is an `idempotency-key-conflict`. A network
 * failure or 5xx leaves the outcome in doubt, so the key is kept.
 */
export function useIdempotencyKey(): {
  header: () => { 'Idempotency-Key': string };
  reset: () => void;
  settle: (error: unknown) => void;
} {
  const ref = useRef(newIdempotencyKey());
  const reset = () => {
    ref.current = newIdempotencyKey();
  };
  return {
    header: () => ({ 'Idempotency-Key': ref.current }),
    reset,
    settle: (error: unknown) => {
      if (error instanceof ProblemError && error.isClientError) reset();
    },
  };
}
