/**
 * Cross-module surface of the identity feature (S2-S7).
 *
 * Another feature imports from here and nothing else of this module: the
 * dependency-cruiser rule `api-module-internals-are-private` enforces it. The
 * global session guard means a new controller needs no import from identity to be
 * protected; only reading the signed-in user does, and that is
 * `AuthenticatedSession` on the request the guard already resolved.
 */
export { IdentityModule } from './identity.module';
export type { AuthenticatedSession } from './application/session.service';
export type { IdentityRequest } from './interface/session.guard';
