import type { SessionResponse } from '@mipyme-os/contracts';

/**
 * A session that was just created: the contract response plus the raw token for
 * the cookie.
 *
 * The token lives here and nowhere else: the interface layer puts it in the
 * HttpOnly cookie and no response body, log line or audit row ever carries it
 * (S6).
 */
export interface StartedSession {
  readonly session: SessionResponse;
  /** Raw opaque token for the `Set-Cookie` header; never persisted as is. */
  readonly token: string;
}
