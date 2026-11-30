import type { UserRole } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  ForbiddenError,
  OwnerImmutableError,
  RoleNotAssignableError,
  SelfManagementError,
} from './identity-errors';
import { assertMayAssignRole, assertMayManageTarget } from './permissions';
import type { User } from './user';

/**
 * S11, S33: the refusal order of the two rules the permission table cannot
 * express on its own.
 *
 * More than one rule can apply to the same request — the owner is also the person
 * sending its own row, and a cashier asking for the `owner` role is refused both
 * for the role and for its lack of the capability — and the answer says which rule
 * decided. An order that drifts turns a 403 "that is the owner" into a 403
 * "you cannot manage anyone" and the panel cannot tell the user why.
 */
function target(id: string, role: UserRole): User {
  return {
    id,
    businessId: 'business-1',
    fullName: id,
    username: id,
    passwordHash: 'argon2id$clave',
    role,
    isActive: true,
  };
}

function refusal(run: () => void): Error {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
    throw error;
  }
  throw new Error('la regla aceptó un caso que debía rechazar');
}

describe('assertMayManageTarget: owner, then self, then the table (S11, S33)', () => {
  it('refuses the owner before the own account, even when it is the actor itself', () => {
    const owner = target('u-owner', 'owner');

    // Nobody manages the owner, not even the owner: the message says why.
    expect(refusal(() => assertMayManageTarget(owner, owner))).toBeInstanceOf(OwnerImmutableError);
  });

  it('refuses the own account before the table', () => {
    const cashier = target('u-cashier', 'cashier');

    // A cashier cannot manage anyone either, but the reason the person sees is
    // the one that applies first.
    expect(refusal(() => assertMayManageTarget(cashier, cashier))).toBeInstanceOf(
      SelfManagementError,
    );
  });

  it('refuses a target the table does not allow last', () => {
    const admin = target('u-admin', 'admin');
    const otherAdmin = target('u-admin-2', 'admin');

    expect(refusal(() => assertMayManageTarget(admin, otherAdmin))).toBeInstanceOf(ForbiddenError);
    // An admin manages a cashier: the table allows it.
    expect(() => assertMayManageTarget(admin, target('u-cashier', 'cashier'))).not.toThrow();
    expect(() => assertMayManageTarget(target('u-owner', 'owner'), admin)).not.toThrow();
  });
});

describe('assertMayAssignRole: the role itself, then the table (S11, S33)', () => {
  it('refuses the owner role before the table, to every actor', () => {
    // A cashier may not assign anything, and an admin may not assign `admin`;
    // `owner` is refused with its own message in both cases.
    for (const actorRole of ['owner', 'admin', 'cashier', 'warehouse'] as const) {
      expect(refusal(() => assertMayAssignRole(actorRole, 'owner'))).toBeInstanceOf(
        RoleNotAssignableError,
      );
    }
  });

  it('refuses an admin role to an admin through the table', () => {
    expect(refusal(() => assertMayAssignRole('admin', 'admin'))).toBeInstanceOf(ForbiddenError);
    expect(() => assertMayAssignRole('admin', 'cashier')).not.toThrow();
    expect(() => assertMayAssignRole('owner', 'admin')).not.toThrow();
  });
});
