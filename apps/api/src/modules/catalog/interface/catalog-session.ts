import type { IdentityRequest } from '../../identity';
import type { CatalogSession } from '../application/catalog-actor';
import { unauthenticated } from './catalog-http-errors';

/**
 * The session of a catalog request (S5, S12).
 *
 * The business and the user come from the session the global guard resolved —
 * never from the body or the URL — so a request cannot name another business. The
 * guard refuses an unauthenticated request before the handler runs; the check here
 * is the type narrowing that keeps `request.identity` from being optional inside
 * the controllers, and it answers the same 401 if a route is ever wired without
 * the guard.
 */
export function sessionOf(request: IdentityRequest): CatalogSession {
  const identity = request.identity;
  if (identity === undefined) {
    throw unauthenticated();
  }
  return { userId: identity.userId, businessId: identity.businessId };
}
