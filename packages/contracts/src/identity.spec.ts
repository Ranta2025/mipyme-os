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
  identityBranchPath,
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
        viewBranchList: true,
        manageBranches: true,
        viewAudit: true,
        viewBackups: true,
        viewCatalog: true,
        manageCatalog: true,
        managePrices: true,
        viewInventory: true,
        manageInventory: true,
        manageInventorySettings: true,
      },
      admin: {
        viewUserList: true,
        manageBasicUsers: true,
        manageAdmins: false,
        changeOwnFullName: false,
        changeOwnPassword: true,
        viewBranchList: true,
        manageBranches: true,
        viewAudit: false,
        viewBackups: true,
        viewCatalog: true,
        manageCatalog: true,
        managePrices: false,
        viewInventory: true,
        manageInventory: true,
        manageInventorySettings: false,
      },
      cashier: {
        viewUserList: false,
        manageBasicUsers: false,
        manageAdmins: false,
        changeOwnFullName: false,
        changeOwnPassword: true,
        viewBranchList: false,
        manageBranches: false,
        viewAudit: false,
        viewBackups: false,
        viewCatalog: true,
        manageCatalog: false,
        managePrices: false,
        viewInventory: true,
        manageInventory: false,
        manageInventorySettings: false,
      },
      warehouse: {
        viewUserList: false,
        manageBasicUsers: false,
        manageAdmins: false,
        changeOwnFullName: false,
        changeOwnPassword: true,
        viewBranchList: false,
        manageBranches: false,
        viewAudit: false,
        viewBackups: false,
        viewCatalog: true,
        manageCatalog: false,
        managePrices: false,
        viewInventory: true,
        manageInventory: true,
        manageInventorySettings: false,
      },
    });
  });

  it('reserves the branches for owner and admin and the audit trail for the owner (S37, S41)', () => {
    for (const role of ROLES) {
      const expected = role === 'owner' || role === 'admin';
      expect(IDENTITY_ROLE_PERMISSIONS[role].viewBranchList, role).toBe(expected);
      expect(IDENTITY_ROLE_PERMISSIONS[role].manageBranches, role).toBe(expected);
      expect(IDENTITY_ROLE_PERMISSIONS[role].viewAudit, role).toBe(role === 'owner');
    }
    // Nobody but the owner reads the trail: it names every address of the business.
    expect(IDENTITY_ROLE_PERMISSIONS.admin.viewAudit).toBe(false);
    expect(IDENTITY_ROLE_PERMISSIONS.cashier.viewAudit).toBe(false);
    expect(IDENTITY_ROLE_PERMISSIONS.warehouse.viewAudit).toBe(false);
  });

  it('reserves the backup status for owner and admin (S51)', () => {
    for (const role of ROLES) {
      const expected = role === 'owner' || role === 'admin';
      expect(IDENTITY_ROLE_PERMISSIONS[role].viewBackups, role).toBe(expected);
    }
    // The status holds nothing sensitive, so the admin may act on it; nobody
    // else does (S51).
    expect(IDENTITY_ROLE_PERMISSIONS.cashier.viewBackups).toBe(false);
    expect(IDENTITY_ROLE_PERMISSIONS.warehouse.viewBackups).toBe(false);
  });

  it('opens the catalog to every role and its management to owner and admin (S12 of the catalog)', () => {
    // S12: `viewCatalog` for the four roles — a cashier needs to look a product
    // and a barcode up to sell it — and `manageCatalog` for the owner and the
    // administrator, the same pair that manages branches (decision 0011).
    for (const role of ROLES) {
      expect(IDENTITY_ROLE_PERMISSIONS[role].viewCatalog, role).toBe(true);
      const manages = role === 'owner' || role === 'admin';
      expect(IDENTITY_ROLE_PERMISSIONS[role].manageCatalog, role).toBe(manages);
    }
    expect(IDENTITY_ROLE_PERMISSIONS.cashier.manageCatalog).toBe(false);
    expect(IDENTITY_ROLE_PERMISSIONS.warehouse.manageCatalog).toBe(false);
  });

  it('keeps the price lists to the owner alone (S39 of the catalog)', () => {
    // S16 and S39: only `managePrices` edits prices, and C3 takes the assumption
    // of the specification literally: the owner, and nobody else — not even the
    // administrator, who may create products.
    expect(IDENTITY_ROLE_PERMISSIONS.owner.managePrices).toBe(true);
    for (const role of ['admin', 'cashier', 'warehouse'] as const) {
      expect(IDENTITY_ROLE_PERMISSIONS[role].managePrices, role).toBe(false);
    }
    // Reading prices stays behind the catalog read every role already carries.
    for (const role of ROLES) {
      expect(IDENTITY_ROLE_PERMISSIONS[role].viewCatalog, role).toBe(true);
    }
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

describe('branch and audit endpoints (S37, S40)', () => {
  it('exposes the branch list and one branch under the versioned base path', () => {
    expect(IDENTITY_PATHS.branches).toBe(`${API_V1_BASE_PATH}/branches`);
    expect(IDENTITY_PATHS.branch).toBe(`${API_V1_BASE_PATH}/branches/:branchId`);
    expect(identityBranchPath('branch-1')).toBe(`${API_V1_BASE_PATH}/branches/branch-1`);
    // Deactivate and reactivate are separate actions, like the user ones.
    expect(identityBranchPath('branch-1', 'deactivate')).toBe(
      `${API_V1_BASE_PATH}/branches/branch-1/deactivate`,
    );
    expect(identityBranchPath('branch-1', 'reactivate')).toBe(
      `${API_V1_BASE_PATH}/branches/branch-1/reactivate`,
    );
    expect(identityBranchPath('a/b')).toBe(`${API_V1_BASE_PATH}/branches/a%2Fb`);
  });

  it('exposes the read-only audit trail', () => {
    expect(IDENTITY_PATHS.audit).toBe(`${API_V1_BASE_PATH}/audit`);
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

  it('answers a duplicate branch name with 409, an unusable branch with 404 and the main branch with a conflict', () => {
    expect(IDENTITY_ERROR_CODES.branchNameTaken).toBe('CONFLICT');
    expect(IDENTITY_ERROR_CODES.branchNotFound).toBe('NOT_FOUND');
    expect(IDENTITY_ERROR_CODES.mainBranchCannotBeDeactivated).toBe('CONFLICT');
    expect(IDENTITY_ERROR_MESSAGES.branchNameTaken).toBe('Ya existe una sucursal con ese nombre.');
    expect(IDENTITY_ERROR_MESSAGES.branchNotFound).toBe('La sucursal no existe.');
    expect(IDENTITY_ERROR_MESSAGES.mainBranchCannotBeDeactivated).toBe(
      'La sucursal principal no se puede desactivar.',
    );
  });

  it('sends every branch message next to the field that caused it (S35)', () => {
    const mapped = [
      [IDENTITY_VALIDATION_MESSAGES.branchNameRequired, 'name'],
      [IDENTITY_VALIDATION_MESSAGES.branchNameTooLong, 'name'],
      [IDENTITY_VALIDATION_MESSAGES.branchNameInvalid, 'name'],
      [IDENTITY_VALIDATION_MESSAGES.branchAddressTooLong, 'address'],
      [IDENTITY_VALIDATION_MESSAGES.branchAddressInvalid, 'address'],
      [IDENTITY_VALIDATION_MESSAGES.branchPhoneTooLong, 'phone'],
      [IDENTITY_VALIDATION_MESSAGES.branchPhoneInvalid, 'phone'],
      // A duplicate name is a 409, not a validation error, and it still belongs
      // next to the name input (S37).
      [IDENTITY_ERROR_MESSAGES.branchNameTaken, 'name'],
    ] as const;

    for (const [message, field] of mapped) {
      expect(IDENTITY_VALIDATION_FIELD_BY_MESSAGE[message]).toBe(field);
    }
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
