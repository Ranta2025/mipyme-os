import type { SessionUser, UserSummary } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import { assignableRoles, canViewUserList, userActionPermissions } from './permissions';

function actor(role: SessionUser['role'], id = 'user-1'): SessionUser {
  return { id, fullName: 'Ana Pérez', username: 'ana', role };
}

function target(overrides: Partial<UserSummary>): UserSummary {
  return {
    id: 'user-2',
    fullName: 'Beto Ruiz',
    username: 'beto',
    role: 'cashier',
    isActive: true,
    ...overrides,
  };
}

describe('S11 permissions on the web', () => {
  it('lets only the owner and the admin see the user list', () => {
    expect(canViewUserList('owner')).toBe(true);
    expect(canViewUserList('admin')).toBe(true);
    expect(canViewUserList('cashier')).toBe(false);
    expect(canViewUserList('warehouse')).toBe(false);
  });

  it('lets the owner manage an admin but an admin not manage another admin', () => {
    const adminTarget = target({ role: 'admin', username: 'beto' });

    expect(userActionPermissions(actor('owner', 'user-1'), adminTarget).edit).toBe(true);
    expect(userActionPermissions(actor('admin', 'user-2'), adminTarget).edit).toBe(false);
    expect(userActionPermissions(actor('admin', 'user-2'), { ...adminTarget, id: 'user-9' }).edit).toBe(
      false,
    );
  });

  it('never gives a manager action over the owner row', () => {
    const ownerTarget = target({ role: 'owner', username: 'ana' });

    for (const actions of [
      userActionPermissions(actor('owner', 'user-3'), ownerTarget),
      userActionPermissions(actor('admin', 'user-3'), ownerTarget),
    ]) {
      expect(actions).toEqual({
        edit: false,
        deactivate: false,
        reactivate: false,
        resetPassword: false,
      });
    }
  });

  it('never gives a manager action over oneself', () => {
    const self = target({ id: 'user-1', role: 'cashier' });

    // A non-owner gets nothing on its own row, not even the full name (S11).
    expect(userActionPermissions(actor('cashier', 'user-1'), self)).toEqual({
      edit: false,
      deactivate: false,
      reactivate: false,
      resetPassword: false,
    });
  });

  it('lets the owner change its own full name and nothing else on itself', () => {
    const self = target({ id: 'user-2', role: 'owner', username: 'ana' });

    expect(userActionPermissions(actor('owner', 'user-2'), self)).toEqual({
      edit: true,
      deactivate: false,
      reactivate: false,
      resetPassword: false,
    });
  });

  it('toggles deactivate and reactivate from the active state', () => {
    const active = userActionPermissions(actor('owner'), target({ isActive: true }));
    const inactive = userActionPermissions(actor('owner'), target({ isActive: false }));

    expect(active.deactivate).toBe(true);
    expect(active.reactivate).toBe(false);
    expect(inactive.deactivate).toBe(false);
    expect(inactive.reactivate).toBe(true);
  });

  it('offers the roles the actor may assign and no owner option', () => {
    expect(assignableRoles('owner')).toEqual(['admin', 'cashier', 'warehouse']);
    expect(assignableRoles('admin')).toEqual(['cashier', 'warehouse']);
    expect(assignableRoles('cashier')).toEqual([]);
    expect(assignableRoles('warehouse')).toEqual([]);
  });
});
