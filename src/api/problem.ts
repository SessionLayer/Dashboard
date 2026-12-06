import type { components } from './schema';

export type ProblemDetails = components['schemas']['ProblemDetails'];

/**
 * The custom problem types of the Control Plane's catalog
 * (`contracts/openapi/problems.md`). Every other error is `about:blank`, where
 * the status code is the whole story; an unrecognised type is treated the same.
 */
export const PROBLEM_TYPE = {
  validationError: 'https://sessionlayer.github.io/problems/validation-error',
  idempotencyKeyConflict:
    'https://sessionlayer.github.io/problems/idempotency-key-conflict',
} as const;

export class ProblemError extends Error {
  readonly status: number | undefined;
  readonly problem: ProblemDetails | undefined;

  constructor(status: number | undefined, problem: ProblemDetails | undefined) {
    super(
      problem?.title ??
        problem?.detail ??
        `Control Plane request failed${status !== undefined ? ` (HTTP ${String(status)})` : ''}`,
    );
    this.name = 'ProblemError';
    this.status = status;
    this.problem = problem;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isConflict(): boolean {
    return this.status === 409;
  }

  /** The problem type; absent or empty means `about:blank` (RFC 9457 4.2.1). */
  get type(): string {
    const t = this.problem?.type;
    return t === undefined || t === '' ? 'about:blank' : t;
  }

  /** A well-formed request that breaks a rule of the resource. */
  get isValidationError(): boolean {
    return this.status === 422 && this.type === PROBLEM_TYPE.validationError;
  }

  /**
   * The Idempotency-Key was already used with a different request body; the
   * first request's outcome stands and nothing was repeated.
   */
  get isIdempotencyKeyConflict(): boolean {
    return (
      this.status === 422 && this.type === PROBLEM_TYPE.idempotencyKeyConflict
    );
  }

  /**
   * The Control Plane answered with a client error, so the request was
   * refused, not left in doubt: sending a corrected one is a new request.
   */
  get isClientError(): boolean {
    return this.status !== undefined && this.status >= 400 && this.status < 500;
  }
}

function isProblemDetails(value: unknown): value is ProblemDetails {
  return typeof value === 'object' && value !== null;
}

/**
 * `T` may be `undefined` for 204 responses (delete/terminate) - callers treat
 * that as success.
 */
export function unwrap<T>(result: {
  data?: T;
  error?: unknown;
  response: Response;
}): T {
  const { data, error, response } = result;
  if (response.ok && error === undefined) {
    return data as T;
  }
  throw new ProblemError(
    response.status,
    isProblemDetails(error) ? error : undefined,
  );
}
