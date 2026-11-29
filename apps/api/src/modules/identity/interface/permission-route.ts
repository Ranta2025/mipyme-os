import { SetMetadata } from '@nestjs/common';
import type { RolePermissions } from '@mipyme-os/contracts';

/**
 * The declaration a private route makes (S12).
 *
 * The API is closed by default: the session guard refuses a route that declares
 * nothing, so forgetting the declaration closes the endpoint instead of opening
 * it. A route declares either one permission of the S11 matrix or "any signed-in
 * user"; the guard checks the permission against the role it just read from the
 * database, and the use case re-checks the target it is about to change.
 *
 * The metadata key and the shape live here, next to `@Public()`, and the
 * all-routes test reads them from every registered controller method.
 */
export const PERMISSION_ROUTE_KEY = 'api:permission-route';

export type RoutePermission = keyof RolePermissions;

export type RouteDeclaration =
  | { readonly kind: 'any-signed-in' }
  | { readonly kind: 'permission'; readonly permission: RoutePermission };

/** The route needs a session, any signed-in user, no capability in particular. */
export const AnySignedIn = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PERMISSION_ROUTE_KEY, { kind: 'any-signed-in' } satisfies RouteDeclaration);

/** The route needs a session whose role carries this capability (S11). */
export const RequirePermission = (
  permission: RoutePermission,
): MethodDecorator & ClassDecorator =>
  SetMetadata(PERMISSION_ROUTE_KEY, { kind: 'permission', permission } satisfies RouteDeclaration);
