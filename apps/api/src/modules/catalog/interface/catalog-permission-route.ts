import { SetMetadata } from '@nestjs/common';
import type { RolePermissions } from '@mipyme-os/contracts';

/**
 * The declaration a catalog route makes (S12, decision 0007).
 *
 * The API is closed by default: the global session guard reads this metadata and
 * refuses a private route that declares nothing, so forgetting the declaration
 * closes the endpoint instead of opening it. The guard's key is the string below —
 * a metadata contract, not a module import — and `route-protection.spec.ts` walks
 * every registered controller with it, so a catalog route that declared nothing,
 * or declared it under another key, fails the suite.
 *
 * Why the decorator is declared here instead of imported: a module is reachable
 * only through its `index.ts` (`.dependency-cruiser.cjs`,
 * `api-module-internals-are-private`) and the identity module does not export its
 * decorator. The key is the knowing duplication, and the all-routes test is what
 * keeps the two copies equal.
 */
export const PERMISSION_ROUTE_KEY = 'api:permission-route';

export type RoutePermission = keyof RolePermissions;

export type RouteDeclaration =
  | { readonly kind: 'any-signed-in' }
  | { readonly kind: 'permission'; readonly permission: RoutePermission };

/** The route needs a session whose role carries this capability (S12). */
export const RequirePermission = (
  permission: RoutePermission,
): MethodDecorator & ClassDecorator =>
  SetMetadata(PERMISSION_ROUTE_KEY, { kind: 'permission', permission } satisfies RouteDeclaration);
