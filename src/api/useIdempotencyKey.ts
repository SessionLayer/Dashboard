import { useRef } from 'react';

import { newIdempotencyKey } from './idempotency';
import { ProblemError } from './problem';

/**
 * A stable Idempotency-Key for one create/action form instance. Held in a ref so
 * a manual retry after a dropped response reuses the SAME key (the Control Plane
 * dedupes → no duplicate resource). Call `reset()` on success so the next
 * distinct action gets a fresh key (otherwise a second create through the same
 * mounted form would be deduped as the first).
 *
 * Call `settle(error)` on failure. A client error (4xx) is a definitive refusal,
 * so whatever the operator submits next is a new request and needs a new key:
 * reusing the old one with a corrected body is an `idempotency-key-conflict`.
 * A network failure or a 5xx leaves the outcome in doubt, so the key is kept
 * for the retry.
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
