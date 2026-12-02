/**
 * Domain failures of the identity block.
 *
 * Messages are for developers and logs only: the interface layer maps each error
 * to the stable code and the Spanish message of the contracts, so a web client
 * never switches on text written here.
 */

/** A business already exists: setup is refused from the second request on (S2). */
export class SetupAlreadyCompletedError extends Error {
  constructor() {
    super('The install already has a business.');
    this.name = 'SetupAlreadyCompletedError';
  }
}

/**
 * The username of the requested owner already exists. Only reachable when the
 * install is not fresh any more, so the client sees the same 409 as setup.
 */
export class UsernameAlreadyTakenError extends Error {
  constructor() {
    super('The requested username already exists.');
    this.name = 'UsernameAlreadyTakenError';
  }
}

/** The signed-in role does not carry the capability, or the target is out of reach (S11, S12). */
export class ForbiddenError extends Error {
  constructor() {
    super('The signed-in role cannot perform this action.');
    this.name = 'ForbiddenError';
  }
}

/** Nobody gives or removes the owner role, manages the owner or deactivates it (S11). */
export class OwnerImmutableError extends Error {
  constructor() {
    super('The owner of the business cannot be managed from here.');
    this.name = 'OwnerImmutableError';
  }
}

/** Nobody changes its own role or deactivates itself (S11). */
export class SelfManagementError extends Error {
  constructor() {
    super('Nobody can change its own role or deactivate itself.');
    this.name = 'SelfManagementError';
  }
}

/** The own password has its own screen; the manager action cannot reset it (S21). */
export class OwnPasswordViaManagerError extends Error {
  constructor() {
    super('The own password is changed from the own-password action, not by a manager.');
    this.name = 'OwnPasswordViaManagerError';
  }
}

/** The requested user does not exist inside the session's business (S12). */
export class UserNotFoundError extends Error {
  constructor() {
    super('The requested user does not exist in this business.');
    this.name = 'UserNotFoundError';
  }
}

/**
 * The requested branch does not exist inside the session's business (S37). A
 * branch of another business answers exactly like a missing one, so the answer
 * cannot confirm that it exists (S5).
 */
export class BranchNotFoundError extends Error {
  constructor() {
    super('The requested branch does not exist in this business.');
    this.name = 'BranchNotFoundError';
  }
}

/** The branch name is taken inside the business, ignoring case (S35). */
export class BranchNameAlreadyTakenError extends Error {
  constructor() {
    super('The requested branch name already exists in this business.');
    this.name = 'BranchNameAlreadyTakenError';
  }
}

/** The main branch can never be deactivated: a business always keeps one active (S35). */
export class MainBranchUndeactivatableError extends Error {
  constructor() {
    super('The main branch of the business cannot be deactivated.');
    this.name = 'MainBranchUndeactivatableError';
  }
}

/** A role outside the assignable set (`owner` included) was requested (S11). */
export class RoleNotAssignableError extends Error {
  constructor() {
    super('The requested role cannot be assigned.');
    this.name = 'RoleNotAssignableError';
  }
}

/** No session, or an expired, revoked or orphaned one (S4, S5). */
export class UnauthenticatedError extends Error {
  constructor() {
    super('The request has no usable session.');
    this.name = 'UnauthenticatedError';
  }
}
