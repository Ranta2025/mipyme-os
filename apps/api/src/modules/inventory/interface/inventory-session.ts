import type { IdentityRequest } from '../../identity';
import type { InventorySession } from '../application/inventory-actor';
import { unauthenticated } from './inventory-http-errors';

/**
 * The session of an inventory request (S24).
 *
 * The business and the user come from the session the global guard resolved — never
 * from the body or the URL — so a request cannot name another business. The guard
 * refuses an unauthenticated request before the handler runs; the check here is the
 * type narrowing that keeps `request.identity` from being optional inside the
 * controllers, and it answers the same 401 if a route is ever wired without the guard.
 */
export function sessionOf(request: IdentityRequest): InventorySession {
  const identity = request.identity;
  if (identity === undefined) {
    throw unauthenticated();
  }
  return { userId: identity.userId, businessId: identity.businessId };
}
