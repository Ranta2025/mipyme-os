import type { FieldError } from '@mipyme-os/contracts';

/**
 * Result of one API call.
 *
 * The caller switches on `failure.kind` first: `unreachable` means the request
 * never got an answer (the API is down or the network is gone), so the screen
 * must say so instead of blaming the data the user typed (S8). `http` carries
 * the stable contract `code` and the Spanish message of the error envelope.
 */
export interface HttpFailure {
  readonly kind: 'http';
  readonly status: number;
  /** Stable machine-readable code of the envelope, or `HTTP_<status>` without one. */
  readonly code: string;
  /** Spanish message of the envelope; empty when the body was not one. */
  readonly message: string;
  /** Diagnostic details of the envelope, for example the invalid fields. */
  readonly details: readonly string[];
  /**
   * The same messages as `details`, each paired with the body field it belongs
   * to. Absent when the envelope carries none, so the screen falls back to the
   * flat list and to `IDENTITY_VALIDATION_FIELD_BY_MESSAGE`.
   */
  readonly fieldErrors?: readonly FieldError[];
}

/** The request never got an answer: no status, no envelope. */
export interface UnreachableFailure {
  readonly kind: 'unreachable';
}

/** The API answered with a body that does not match the contract. */
export interface UnexpectedFailure {
  readonly kind: 'unexpected';
}

export type ApiFailure = HttpFailure | UnreachableFailure | UnexpectedFailure;

export type ApiResult<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly failure: ApiFailure };

/** `true` when the API answered 401: no session, or an expired or revoked one. */
export function isUnauthenticated<T>(result: ApiResult<T>): boolean {
  return !result.ok && result.failure.kind === 'http' && result.failure.status === 401;
}

/** Failure of a call that answered with a body the client cannot trust. */
export function unexpectedResult<T>(): ApiResult<T> {
  return { ok: false, failure: { kind: 'unexpected' } };
}
