import type { AuthenticatedSession } from './session.service';
import type { SessionRepository } from './ports/session.repository';
import type { Clock } from '../domain/ports/clock.port';
import { UnauthenticatedError } from '../domain/identity-errors';
import { isSessionExpired, type SessionExpiryPolicy } from '../domain/session';

/**
 * The session re-check of a request that hashed a password (S13, S23).
 *
 * Since S23 a password is verified and hashed with **no** unit of work open, so
 * the request spends ~100 ms in argon2 with nothing locked. In that window a
 * logout, a deactivation, a role change or a reset can revoke the very session
 * that made the request. A session of a state that no longer exists must write
 * nothing and answer like any ended session, so the unit that is about to store
 * the hash calls this after locking the actor's row.
 *
 * The order is the one of decision 0007 — the user row first — and that is what
 * makes a plain read enough: every path that revokes sessions (logout, password
 * reset, own password change, deactivation, role change) takes the same user row
 * before touching the session rows, so a revocation is either already committed
 * when this read happens (and the answer is 401) or it waits for this unit and
 * revokes the session it just left. An expired session is refused for the same
 * reason the guard would refuse it: hashing takes time out of the idle window too.
 */
export interface LiveSessionDependencies {
  readonly sessions: SessionRepository;
  readonly clock: Clock;
  readonly sessionPolicy: SessionExpiryPolicy;
}

export async function requireLiveSession(
  dependencies: LiveSessionDependencies,
  identity: AuthenticatedSession,
): Promise<void> {
  const session = await dependencies.sessions.findById(identity.sessionId);
  if (
    session === undefined ||
    session.revokedAt !== null ||
    session.userId !== identity.userId ||
    session.businessId !== identity.businessId ||
    isSessionExpired(session, dependencies.sessionPolicy, dependencies.clock.now())
  ) {
    throw new UnauthenticatedError();
  }
}
