import { describe, expect, it } from 'vitest';
import {
  API_V1_BASE_PATH,
  IDENTITY_ASSIGNABLE_ROLES,
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_MANAGED_ROLES,
  IDENTITY_PATHS,
  IDENTITY_ROLE_PERMISSIONS,
  IDENTITY_VALIDATION_FIELD_BY_MESSAGE,
  IDENTITY_VALIDATION_MESSAGES,
  canManageUser,
  identityUserPath,
  type UserRole,
} from './index.js';

/**
 * The permission model of S11 and the user-management contracts of S10, S20 and
 * S21, checked against the table of the specification itself: the API and the
 * panel both read these values, so a wrong cell is a security bug, not a typo.
 */

const ROLES: readonly UserRole[] = ['owner', 'admin', 'cashier', 'warehouse'];

describe('permission matrix (S11)', () => {
  it('keeps the four roles of the install', () => {
    expect([...ROLES]).toEqual(['owner', 'admin', 'cashier', 'warehouse']);
  });

  it('matches the table of S11 cell by cell', () => {
    // Row by row, in the order of the specification table.
    expect(IDENTITY_ROLE_PERMISSIONS).toEqual({
      owner: {
        viewUserList: true,
        manageBasicUsers: true,
        manageAdmins: true,
        changeOwnFullName: true,
        changeOwnPassword: true,
      },
      admin: {
        viewUserList: true,
        manageBasicUsers: true,
        manageAdmins: false,
        changeOwnFullName: false,
        changeOwnPassword: true,
      },
      cashier: {
        viewUserList: false,
        manageBasicUsers: false,
        manageAdmins: false,
        changeOwnFullName: false,
        changeOwnPassword: true,
      },
      warehouse: {
        viewUserList: false,
        manageBasicUsers: false,
        manageAdmins: false,
        changeOwnFullName: false,
        changeOwnPassword: true,
      },
    });
  });

  it('never assigns the owner role (S11: it is created only by setup)', () => {
    expect([...IDENTITY_ASSIGNABLE_ROLES]).toEqual(['admin', 'cashier', 'warehouse']);
  });

  it('lets the owner manage everyone and an admin only cashier and warehouse', () => {
    expect(IDENTITY_MANAGED_ROLES).toEqual({
      owner: ['admin', 'cashier', 'warehouse'],
      admin: ['cashier', 'warehouse'],
      cashier: [],
      warehouse: [],
    });
  });

  it('answers the management question the server must ask per target role', () => {
    // Owner: manages admin, cashier and warehouse, and never an owner (self or not).
    expect(canManageUser('owner', 'admin')).toBe(true);
    expect(canManageUser('owner', 'cashier')).toBe(true);
    expect(canManageUser('owner', 'warehouse')).toBe(true);
    expect(canManageUser('owner', 'owner')).toBe(false);
    // Admin: cashier and warehouse only, never another admin, the owner or itself.
    expect(canManageUser('admin', 'cashier')).toBe(true);
    expect(canManageUser('admin', 'warehouse')).toBe(true);
    expect(canManageUser('admin', 'admin')).toBe(false);
    expect(canManageUser('admin', 'owner')).toBe(false);
    // Nobody else manages anyone.
    for (const role of ['cashier', 'warehouse'] as const) {
      for (const target of ROLES) {
        expect(canManageUser(role, target)).toBe(false);
      }
    }
  });
});

describe('user endpoints (S10, S20, S21)', () => {
  it('exposes the users endpoints under the versioned base path', () => {
    expect(IDENTITY_PATHS.users).toBe(`${API_V1_BASE_PATH}/users`);
    expect(IDENTITY_PATHS.ownPassword).toBe(`${API_V1_BASE_PATH}/auth/password`);
    expect(identityUserPath('user-1')).toBe(`${API_V1_BASE_PATH}/users/user-1`);
    expect(identityUserPath('user-1', 'deactivate')).toBe(
      `${API_V1_BASE_PATH}/users/user-1/deactivate`,
    );
    expect(identityUserPath('user-1', 'reactivate')).toBe(
      `${API_V1_BASE_PATH}/users/user-1/reactivate`,
    );
    expect(identityUserPath('user-1', 'password')).toBe(
      `${API_V1_BASE_PATH}/users/user-1/password`,
    );
  });
});

describe('messages of user management (S10-S22)', () => {
  it('has one Spanish message per refusal, keyed by its stable code', () => {
    expect(IDENTITY_ERROR_CODES.forbidden).toBe('FORBIDDEN');
    expect(IDENTITY_ERROR_CODES.notFound).toBe('NOT_FOUND');
    expect(IDENTITY_ERROR_CODES.usernameTaken).toBe('CONFLICT');
    expect(IDENTITY_ERROR_CODES.validation).toBe('VALIDATION_ERROR');
    expect(IDENTITY_ERROR_MESSAGES.forbidden).toBe('No tienes permiso para realizar esta acción.');
    expect(IDENTITY_ERROR_MESSAGES.userNotFound).toBe('El usuario no existe.');
    expect(IDENTITY_ERROR_MESSAGES.usernameTaken).toBe('Ese nombre de usuario ya está en uso.');
    expect(IDENTITY_ERROR_MESSAGES.ownerImmutable).toBe(
      'El dueño de la empresa no se puede modificar desde aquí.',
    );
    expect(IDENTITY_ERROR_MESSAGES.selfManagement).toBe(
      'No puedes cambiar tu propio rol ni desactivar tu cuenta.',
    );
    expect(IDENTITY_ERROR_MESSAGES.ownPasswordViaManager).toBe(
      'Para cambiar tu contraseña usa la opción "Cambiar contraseña".',
    );
    expect(IDENTITY_ERROR_MESSAGES.currentPasswordWrong).toBe(
      'La contraseña actual no es correcta.',
    );
  });

  it('sends every user-management message next to the field that caused it', () => {
    const mapped = [
      [IDENTITY_VALIDATION_MESSAGES.fullNameRequired, 'fullName'],
      [IDENTITY_VALIDATION_MESSAGES.fullNameTooLong, 'fullName'],
      [IDENTITY_VALIDATION_MESSAGES.fullNameInvalid, 'fullName'],
      [IDENTITY_VALIDATION_MESSAGES.usernameRequired, 'username'],
      [IDENTITY_VALIDATION_MESSAGES.usernameLength, 'username'],
      [IDENTITY_VALIDATION_MESSAGES.usernameInvalid, 'username'],
      [IDENTITY_VALIDATION_MESSAGES.roleRequired, 'role'],
      [IDENTITY_VALIDATION_MESSAGES.roleInvalid, 'role'],
      [IDENTITY_VALIDATION_MESSAGES.roleNotAssignable, 'role'],
      [IDENTITY_VALIDATION_MESSAGES.passwordRequired, 'password'],
      [IDENTITY_VALIDATION_MESSAGES.passwordMinLength, 'password'],
      [IDENTITY_VALIDATION_MESSAGES.passwordTooLong, 'password'],
      [IDENTITY_VALIDATION_MESSAGES.currentPasswordRequired, 'currentPassword'],
      [IDENTITY_VALIDATION_MESSAGES.currentPasswordWrong, 'currentPassword'],
      [IDENTITY_VALIDATION_MESSAGES.newPasswordRequired, 'newPassword'],
      [IDENTITY_VALIDATION_MESSAGES.newPasswordMinLength, 'newPassword'],
      [IDENTITY_VALIDATION_MESSAGES.newPasswordTooLong, 'newPassword'],
      [IDENTITY_ERROR_MESSAGES.usernameTaken, 'username'],
    ] as const;

    for (const [message, field] of mapped) {
      expect(IDENTITY_VALIDATION_FIELD_BY_MESSAGE[message]).toBe(field);
    }
  });
});
