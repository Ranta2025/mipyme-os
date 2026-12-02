import {
  IDENTITY_ROLE_PERMISSIONS,
  IDENTITY_MANAGED_ROLES,
  canManageUser,
  type AssignableUserRole,
  type BranchSummary,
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

/** Whether this role changes its own full name; only the owner does (S11). */
export function canChangeOwnFullName(role: UserRole): boolean {
  return IDENTITY_ROLE_PERMISSIONS[role].changeOwnFullName;
}

/**
 * Whether the edit panel must hide the role choice: the actor's own row keeps
 * its role, because nobody changes its own role (S11). The body still carries
 * it unchanged, which is what the API expects.
 */
export function keepsOwnRole(actor: SessionUser, target: UserSummary): boolean {
  return actor.id === target.id;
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
 * What the signed-in user may do with one row: the owner edits its own full
 * name and nothing else on itself, nobody manages the owner, an admin does not
 * manage another admin or itself, and the active state decides between
 * deactivate and reactivate (S11, S21).
 */
export function userActionPermissions(
  actor: SessionUser,
  target: UserSummary,
): UserActionPermissions {
  if (keepsOwnRole(actor, target)) {
    // Own row: only the full name, and only for the owner (S11). Nobody changes
    // its own role or deactivates itself, and the own password has its screen.
    return { ...NO_ACTIONS, edit: canChangeOwnFullName(actor.role) };
  }
  if (!canManageUser(actor.role, target.role)) {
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

/** Whether this role reaches the branches screen at all (S39; owner and admin). */
export function canViewBranchList(role: UserRole): boolean {
  return IDENTITY_ROLE_PERMISSIONS[role].viewBranchList;
}

/** Whether this role creates, edits, deactivates and reactivates branches (S39). */
export function canManageBranches(role: UserRole): boolean {
  return IDENTITY_ROLE_PERMISSIONS[role].manageBranches;
}

/** Whether this role reads the audit trail: only the owner (S41, S42). */
export function canViewAudit(role: UserRole): boolean {
  return IDENTITY_ROLE_PERMISSIONS[role].viewAudit;
}

/** Whether this role reads the backup status (S51, S52: owner and admin). */
export function canViewBackups(role: UserRole): boolean {
  return IDENTITY_ROLE_PERMISSIONS[role].viewBackups;
}

/** The actions offered on one row of the branch list (S39). */
export interface BranchActionPermissions {
  /** Edit name, address and phone; the state changes through the two below. */
  readonly edit: boolean;
  readonly deactivate: boolean;
  readonly reactivate: boolean;
}

/**
 * What the screen offers on one branch: the main branch can be renamed and
 * edited but never deactivated, so a business always keeps one active branch
 * (S35), and a deactivated branch is reactivated instead of deactivated.
 */
export function branchActionPermissions(branch: BranchSummary): BranchActionPermissions {
  return {
    edit: true,
    deactivate: branch.isActive && !branch.isMain,
    reactivate: !branch.isActive,
  };
}
