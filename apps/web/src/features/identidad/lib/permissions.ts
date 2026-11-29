import {
  IDENTITY_ROLE_PERMISSIONS,
  IDENTITY_MANAGED_ROLES,
  canManageUser,
  type AssignableUserRole,
  type SessionUser,
  type UserRole,
  type UserSummary,
} from '@mipyme-os/contracts';

/**
 * The S11 permission table as the screen reads it.
 *
 * The panel never retypes the matrix: it asks these helpers, which answer from
 * `IDENTITY_ROLE_PERMISSIONS` and `IDENTITY_MANAGED_ROLES` — the same values the
 * API decides with — so an action is hidden exactly when the server would
 * refuse it (S17).
 */

/** Whether this role reaches the user list at all (S11, S20). */
export function canViewUserList(role: UserRole): boolean {
  return IDENTITY_ROLE_PERMISSIONS[role].viewUserList;
}

/** The manager actions offered on one row of the list. */
export interface UserActionPermissions {
  /** Edit the full name and the role (S10). */
  readonly edit: boolean;
  readonly deactivate: boolean;
  readonly reactivate: boolean;
  readonly resetPassword: boolean;
}

const NO_ACTIONS: UserActionPermissions = {
  edit: false,
  deactivate: false,
  reactivate: false,
  resetPassword: false,
};

/**
 * What the signed-in user may do with one row: nobody manages itself, nobody
 * manages the owner, an admin does not manage another admin or itself, and the
 * active state decides between deactivate and reactivate (S11, S21).
 */
export function userActionPermissions(
  actor: SessionUser,
  target: UserSummary,
): UserActionPermissions {
  if (actor.id === target.id || !canManageUser(actor.role, target.role)) {
    return NO_ACTIONS;
  }
  return {
    edit: true,
    deactivate: target.isActive,
    reactivate: !target.isActive,
    resetPassword: true,
  };
}

/**
 * Roles the actor may create a user with or assign to an existing one. `owner`
 * is never among them: setup is the only thing that creates it (S11).
 */
export function assignableRoles(actorRole: UserRole): readonly AssignableUserRole[] {
  return IDENTITY_MANAGED_ROLES[actorRole];
}

/** Whether the actor may create any user at all. */
export function canCreateUser(actorRole: UserRole): boolean {
  return assignableRoles(actorRole).length > 0;
}
