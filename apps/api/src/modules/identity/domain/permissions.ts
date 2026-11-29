import {
  IDENTITY_ASSIGNABLE_ROLES,
  IDENTITY_ROLE_PERMISSIONS,
  canManageUser,
  type AssignableUserRole,
  type RolePermissions,
  type UserRole,
} from '@mipyme-os/contracts';
import {
  ForbiddenError,
  OwnerImmutableError,
  RoleNotAssignableError,
  SelfManagementError,
} from './identity-errors';
import type { User } from './user';

/**
 * Rules of the S11 matrix that need more than one row of the table.
 *
 * The table itself lives in `@mipyme-os/contracts`, so the guard, the use cases
 * and the panel read the same values. Here are the decisions the table cannot
 * express on its own: who may act on which target, and which roles may be
 * assigned.
 */

/** Every role of the install, in the order the panel shows them. */
export const IDENTITY_ROLES: readonly UserRole[] = ['owner', 'admin', 'cashier', 'warehouse'];

/** Whether `role` is a role this install knows. */
export function isUserRole(value: string): value is UserRole {
  return (IDENTITY_ROLES as readonly string[]).includes(value);
}

/** Whether `role` may be created or assigned (everything but `owner`). */
export function isAssignableRole(value: string): value is AssignableUserRole {
  return (IDENTITY_ASSIGNABLE_ROLES as readonly string[]).includes(value);
}

/** One row of the S11 table for this role. */
export function permissionsOf(role: UserRole): RolePermissions {
  return IDENTITY_ROLE_PERMISSIONS[role];
}

/** Whether the role carries the capability, with no target in play. */
export function hasPermission(role: UserRole, permission: keyof RolePermissions): boolean {
  return IDENTITY_ROLE_PERMISSIONS[role][permission];
}

/**
 * Refuses a manager action the matrix does not allow on this target.
 *
 * The owner is refused first and with its own message, because nobody manages
 * it; the own account is refused before the table, because changing the own role
 * or deactivating oneself is never a capability.
 */
export function assertMayManageTarget(
  actor: { readonly id: string; readonly role: UserRole },
  target: User,
): void {
  if (target.role === 'owner') {
    throw new OwnerImmutableError();
  }
  if (target.id === actor.id) {
    throw new SelfManagementError();
  }
  if (!canManageUser(actor.role, target.role)) {
    throw new ForbiddenError();
  }
}

/** Refuses a role the actor may not assign, and the `owner` role to everyone. */
export function assertMayAssignRole(actorRole: UserRole, role: UserRole): void {
  if (role === 'owner' || !isAssignableRole(role)) {
    throw new RoleNotAssignableError();
  }
  if (!canManageUser(actorRole, role)) {
    throw new ForbiddenError();
  }
}
