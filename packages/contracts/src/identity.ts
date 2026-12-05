/**
 * Identity endpoints: first-run setup, login, logout and the current session.
 *
 * Paths are absolute because the panel always talks to its own origin: the Vite
 * proxy in development and nginx in the Docker image forward `/api` to the API,
 * so there is no CORS and no cross-site cookie. The session token is opaque and
 * only travels in an HttpOnly cookie, so no shape here carries a token, a
 * password, a password hash or a session id (S6).
 */

/** Every versioned endpoint: the `api` prefix plus URI version `1`. */
export const API_V1_BASE_PATH = '/api/v1';

/** Paths of the identity endpoints, sent relative to the panel's origin. */
export const IDENTITY_PATHS = {
  /** `GET`: does this install still need the first-run setup? Public. */
  setupStatus: `${API_V1_BASE_PATH}/setup/status`,
  /** `POST`: business and owner in one transaction. Public; 409 once a business exists. */
  setup: `${API_V1_BASE_PATH}/setup`,
  /** `POST`: username and password, and the session cookie comes back in the response. Public. */
  login: `${API_V1_BASE_PATH}/auth/login`,
  /** `POST`: revokes the current session. Requires a session. */
  logout: `${API_V1_BASE_PATH}/auth/logout`,
  /** `GET`: the signed-in user and its business. Requires a session. */
  session: `${API_V1_BASE_PATH}/auth/session`,
  /** `GET` the user list (S20) and `POST` to create a user (S10); needs a permission. */
  users: `${API_V1_BASE_PATH}/users`,
  /** `PATCH`: full name and role of one user; needs a permission. */
  user: `${API_V1_BASE_PATH}/users/:userId`,
  /** `POST`: deactivates one user; `POST /reactivate` brings it back (S10). */
  userDeactivate: `${API_V1_BASE_PATH}/users/:userId/deactivate`,
  /** `POST`: reactivates one user; repeating it succeeds without a new audit row. */
  userReactivate: `${API_V1_BASE_PATH}/users/:userId/reactivate`,
  /** `POST`: a manager sets a new password for one user (S15). */
  userPassword: `${API_V1_BASE_PATH}/users/:userId/password`,
  /** `POST`: the signed-in user changes its own password with the current one (S14). */
  ownPassword: `${API_V1_BASE_PATH}/auth/password`,
  /** `GET` the branches of the business (S37) and `POST` to create one; needs a permission. */
  branches: `${API_V1_BASE_PATH}/branches`,
  /** `PATCH`: name, address and phone of one branch; needs a permission. */
  branch: `${API_V1_BASE_PATH}/branches/:branchId`,
  /** `POST`: deactivates one branch; `POST /reactivate` brings it back (S35). */
  branchDeactivate: `${API_V1_BASE_PATH}/branches/:branchId/deactivate`,
  /** `POST`: reactivates one branch; repeating it succeeds without a new audit row. */
  branchReactivate: `${API_V1_BASE_PATH}/branches/:branchId/reactivate`,
  /** `GET`: the audit trail of the business, newest first (S40). Read-only. */
  audit: `${API_V1_BASE_PATH}/audit`,
} as const;

/** Manager actions of one user, the suffix of its path. */
export type IdentityUserAction = 'deactivate' | 'reactivate' | 'password';

/**
 * Path of one user, with or without a manager action: the panel builds it from
 * the id the list returned, so no screen has to concatenate paths by hand.
 */
export function identityUserPath(userId: string, action?: IdentityUserAction): string {
  const base = `${API_V1_BASE_PATH}/users/${encodeURIComponent(userId)}`;
  return action === undefined ? base : `${base}/${action}`;
}

/** Actions of one branch that are their own endpoint (S35). */
export type IdentityBranchAction = 'deactivate' | 'reactivate';

/**
 * Path of one branch, with or without the state action of S35. The branch comes
 * from the list, so the panel never concatenates this path by hand either.
 */
export function identityBranchPath(branchId: string, action?: IdentityBranchAction): string {
  const base = `${API_V1_BASE_PATH}/branches/${encodeURIComponent(branchId)}`;
  return action === undefined ? base : `${base}/${action}`;
}

/** Any path `IDENTITY_PATHS` maps to. */
export type IdentityPath = (typeof IDENTITY_PATHS)[keyof typeof IDENTITY_PATHS];

/**
 * Roles of the install. Block 1 only creates the `owner`; the others arrive
 * with user management, so the web must already display them.
 */
export type UserRole = 'owner' | 'admin' | 'cashier' | 'warehouse';

/**
 * Roles a user may be created with or changed to. `owner` is missing on
 * purpose: there is exactly one per business and setup is the only thing that
 * creates it (S11).
 */
export type AssignableUserRole = Exclude<UserRole, 'owner'>;

/** The roles `POST /users` can create and `PATCH /users/:id` can assign. */
export const IDENTITY_ASSIGNABLE_ROLES: readonly AssignableUserRole[] = [
  'admin',
  'cashier',
  'warehouse',
];

/**
 * One row of the S11 table. `manageBasicUsers` covers every manager action
 * (create, edit, deactivate, reactivate, reset password) on a `cashier` or a
 * `warehouse`; `manageAdmins` is the owner-only right to create an `admin`,
 * change a role to or from `admin`, or manage an `admin`. Changing the own role
 * and deactivating oneself is never a capability: it is refused to everyone.
 */
export interface RolePermissions {
  readonly viewUserList: boolean;
  readonly manageBasicUsers: boolean;
  readonly manageAdmins: boolean;
  /** Only the owner may hand in a different full name for itself (S11). */
  readonly changeOwnFullName: boolean;
  readonly changeOwnPassword: boolean;
  /**
   * The branches screen of S37: `viewBranchList` lists them, `manageBranches`
   * creates, edits, deactivates and reactivates them. Both belong to `owner` and
   * `admin` and to nobody else (S37).
   */
  readonly viewBranchList: boolean;
  readonly manageBranches: boolean;
  /** The audit trail of S40: only the owner, because it names every address (S41). */
  readonly viewAudit: boolean;
  /**
   * The backup status of S51: `owner` and `admin`, and nobody else. The status
   * holds nothing sensitive; the admin may need it to act on a failed backup.
   */
  readonly viewBackups: boolean;
  /**
   * The catalog screens (S12 of the catalog): products, categories, units and
   * barcodes. `viewCatalog` is for every role — a cashier looks a product and a
   * barcode up to sell it — and `manageCatalog` for `owner` and `admin`, the same
   * pair that manages branches (decision 0011). Prices are a separate capability
   * of block C3.
   */
  readonly viewCatalog: boolean;
  readonly manageCatalog: boolean;
  /**
   * The price lists of block C3 (S16, S39): the only capability that creates,
   * renames, deactivates and reactivates a list and sets or ends a price. It is
   * **owner only**: S16 says only an authorized role edits prices and S39 takes
   * that as the owner alone, so an `admin` may create a product but not price it.
   * Reading prices needs `viewCatalog`, which every role already carries, because
   * a cashier resolves the price of a sale.
   */
  readonly managePrices: boolean;
  /**
   * The inventory screens of block I1 (S24): stock by warehouse, the kardex and
   * the documents. `viewInventory` is for every role — a cashier looks the stock
   * up to sell it — and `manageInventory` for `owner`, `admin` and `warehouse`:
   * a cashier gets 403 on every write, which is the one cell S24 spells out.
   */
  readonly viewInventory: boolean;
  readonly manageInventory: boolean;
  /**
   * The negative-stock setting of S23: only the owner turns an exit beyond the
   * available layers from a 409 into an accepted movement, and the change is
   * audited. It is owner only, like prices (S39).
   */
  readonly manageInventorySettings: boolean;
}

/**
 * The permission matrix of S11, row by row.
 *
 * The API decides with these values, and the panel hides the actions they deny
 * (S17), so both read the same table instead of repeating it.
 */
export const IDENTITY_ROLE_PERMISSIONS: Readonly<Record<UserRole, RolePermissions>> = {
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
};

/**
 * Roles a manager may act on with the actions of S10, per actor role. `owner`
 * is in no list: nobody gives or removes that role, and the owner's own full
 * name is the `changeOwnFullName` capability, not a manager action.
 */
export const IDENTITY_MANAGED_ROLES: Readonly<Record<UserRole, readonly AssignableUserRole[]>> = {
  owner: ['admin', 'cashier', 'warehouse'],
  admin: ['cashier', 'warehouse'],
  cashier: [],
  warehouse: [],
};

/**
 * Whether a manager of `actorRole` may manage a user whose role is `targetRole`.
 *
 * Self-management is not asked here: the caller compares the ids first, because
 * nobody changes its own role or deactivates itself (S11).
 */
export function canManageUser(actorRole: UserRole, targetRole: UserRole): boolean {
  const managed: readonly UserRole[] = IDENTITY_MANAGED_ROLES[actorRole];
  return managed.includes(targetRole);
}

/** The business the session belongs to. One business per install. */
export interface BusinessSummary {
  readonly id: string;
  readonly name: string;
}

/** The signed-in user, as the shell displays it. Never includes credentials. */
export interface SessionUser {
  readonly id: string;
  readonly fullName: string;
  readonly username: string;
  readonly role: UserRole;
}

/** Body of `GET /api/v1/auth/session`, and of a successful setup or login. */
export interface SessionResponse {
  readonly user: SessionUser;
  readonly business: BusinessSummary;
}

/**
 * One user as the management screen lists it (S20): full name, username, role
 * and active state. Never a password, a hash or a session (S6).
 */
export interface UserSummary {
  readonly id: string;
  readonly fullName: string;
  readonly username: string;
  readonly role: UserRole;
  readonly isActive: boolean;
}

/** Body of `GET /api/v1/users`: every user of the business, ordered by full name (S20). */
export interface UserListResponse {
  readonly users: readonly UserSummary[];
}

/** Result of creating, editing, deactivating or reactivating one user. */
export interface UserResponse {
  readonly user: UserSummary;
}

/**
 * Body of `POST /api/v1/users` (S10): a manager creates a user with an initial
 * password it types (S15). `owner` is not a valid role here (S11).
 */
export interface CreateUserRequest {
  readonly fullName: string;
  readonly username: string;
  readonly role: UserRole;
  readonly password: string;
}

/**
 * Body of `PATCH /api/v1/users/:userId`: the editable fields of a user, sent
 * whole so the same request says what the name and the role must become. The
 * username cannot be changed (S10).
 */
export interface UpdateUserRequest {
  readonly fullName: string;
  readonly role: UserRole;
}

/** Body of `POST /api/v1/users/:userId/password`: the manager types the new password. */
export interface ResetUserPasswordRequest {
  readonly password: string;
}

/**
 * Body of `POST /api/v1/auth/password` (S14): the current password proves it is
 * the owner of the session; a wrong one changes nothing and is throttled like a
 * failed login.
 */
export interface ChangeOwnPasswordRequest {
  readonly currentPassword: string;
  readonly newPassword: string;
}

/** Result of a password change or reset: the new password never comes back (S6). */
export interface PasswordChangedResponse {
  readonly passwordChanged: true;
}

/**
 * One branch as the screen of S39 lists it (S35): the state, the main marker and
 * the two optional contact fields. Deactivated branches stay in the list; a
 * branch is never deleted.
 *
 * The business is never part of any of these shapes: it comes from the session
 * (S5), so a request cannot name it and a branch of another business answers 404.
 */
export interface BranchSummary {
  readonly id: string;
  /** Trimmed, 1 to 80 characters, unique per business ignoring case. */
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
  readonly isActive: boolean;
  /** The one branch of the business that can never be deactivated (S35). */
  readonly isMain: boolean;
}

/** Body of `GET /api/v1/branches`; the main branch is always in it (S37). */
export interface BranchListResponse {
  readonly branches: readonly BranchSummary[];
}

/** Result of creating, editing, deactivating or reactivating one branch. */
export interface BranchResponse {
  readonly branch: BranchSummary;
}

/**
 * Body of `POST /api/v1/branches` (S35): the name is required and trimmed; a
 * blank address or phone is stored as `null`, not as an empty string.
 */
export interface CreateBranchRequest {
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
}

/**
 * Body of `PATCH /api/v1/branches/:branchId`: the editable fields, sent whole,
 * so the same request says what the name, the address and the phone must become.
 * The state changes through the deactivate and reactivate actions, not here.
 */
export interface UpdateBranchRequest {
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
}

/** Body of `GET /api/v1/setup/status`. Public. */
export interface SetupStatusResponse {
  /** `true` while no business exists; `POST /setup` answers 409 once one does. */
  readonly setupRequired: boolean;
}

/**
 * Body of `POST /api/v1/setup`: the business and its owner are created in one
 * transaction, and exactly one of two concurrent requests wins (HTTP 409 for
 * the loser).
 */
export interface SetupRequest {
  readonly businessName: string;
  readonly ownerFullName: string;
  readonly username: string;
  readonly password: string;
}

/** Result of a successful setup: the owner is already signed in. */
export type SetupResponse = SessionResponse;

/**
 * Body of `POST /api/v1/auth/login`.
 *
 * Matching `username` ignores its case, and there is no email because a cashier
 * on a LAN may not have one. A wrong user, a wrong password and an inactive
 * user all answer 401 with the same message; repeated failures are throttled.
 */
export interface LoginRequest {
  readonly username: string;
  readonly password: string;
}

/** Result of a successful login; the session cookie is already set. */
export type LoginResponse = SessionResponse;

/** Body of `POST /api/v1/auth/logout`: the session is revoked server-side. */
export interface LogoutResponse {
  readonly loggedOut: true;
}

/**
 * Spanish messages whose exact wording is part of the contract: the identity
 * cases that must not be described apart (`invalidCredentials` also covers an
 * inactive user) live here so the API cannot drift from the screens. The
 * remaining identity failures keep the platform defaults, which are
 * "Necesitas iniciar sesión para continuar." for `UNAUTHORIZED` and
 * "Demasiadas solicitudes. Inténtalo de nuevo más tarde." for
 * `TOO_MANY_REQUESTS`.
 */
export const IDENTITY_ERROR_MESSAGES = {
  /** 409, `CONFLICT`: setup is refused from the second request on. */
  setupAlreadyCompleted: 'La empresa ya está configurada. Inicia sesión para continuar.',
  /** 401, `UNAUTHORIZED`: wrong user, wrong password and inactive user. */
  invalidCredentials: 'Usuario o contraseña incorrectos.',
  /** 403, `FORBIDDEN`: state-changing request sent from a foreign origin. */
  foreignOrigin:
    'No se pudo verificar el origen de la solicitud. Recarga la página e inténtalo de nuevo.',
  /** 403, `FORBIDDEN`: the signed-in role does not have the capability (S12). */
  forbidden: 'No tienes permiso para realizar esta acción.',
  /** 404, `NOT_FOUND`: no such user inside the session's business (S12). */
  userNotFound: 'El usuario no existe.',
  /** 409, `CONFLICT`: the username is taken, ignoring case, also after deactivation (S21). */
  usernameTaken: 'Ese nombre de usuario ya está en uso.',
  /** 403, `FORBIDDEN`: the owner is only reachable for its own name and password (S11). */
  ownerImmutable: 'El dueño de la empresa no se puede modificar desde aquí.',
  /** 403, `FORBIDDEN`: nobody changes its own role or deactivates itself (S11). */
  selfManagement: 'No puedes cambiar tu propio rol ni desactivar tu cuenta.',
  /** 403, `FORBIDDEN`: the manager action cannot reset the own password (S21). */
  ownPasswordViaManager: 'Para cambiar tu contraseña usa la opción "Cambiar contraseña".',
  /** 400, `VALIDATION_ERROR`: the current password of S14 does not match. */
  currentPasswordWrong: 'La contraseña actual no es correcta.',
  /** 409, `CONFLICT`: the branch name is taken inside the business, ignoring case (S35). */
  branchNameTaken: 'Ya existe una sucursal con ese nombre.',
  /** 404, `NOT_FOUND`: no such branch inside the session's business (S37). */
  branchNotFound: 'La sucursal no existe.',
  /** 409, `CONFLICT`: the main branch can never be deactivated, so a business keeps one (S35). */
  mainBranchCannotBeDeactivated: 'La sucursal principal no se puede desactivar.',
} as const;

/**
 * Messages of a rejected setup or login body (HTTP 400, `VALIDATION_ERROR`).
 *
 * The form can show them next to the input without inspecting the text: the API
 * sends each one in `details` (the flat list it always sent) and again in
 * `fieldErrors`, and `IDENTITY_VALIDATION_FIELD_BY_MESSAGE` is the one place that
 * says which input owns which message. The API builds its messages from these
 * constants, so the two sides cannot disagree on a single character.
 */
export const IDENTITY_VALIDATION_MESSAGES = {
  businessNameRequired: 'El nombre de la empresa es obligatorio.',
  businessNameTooLong: 'El nombre de la empresa no puede superar los 120 caracteres.',
  businessNameInvalid: 'El nombre de la empresa contiene caracteres no válidos.',
  ownerFullNameRequired: 'El nombre del dueño es obligatorio.',
  ownerFullNameTooLong: 'El nombre del dueño no puede superar los 120 caracteres.',
  ownerFullNameInvalid: 'El nombre del dueño contiene caracteres no válidos.',
  usernameRequired: 'El usuario es obligatorio.',
  usernameLength: 'El usuario debe tener entre 3 y 40 caracteres.',
  usernameInvalid: 'El usuario solo admite letras, números, punto, guion y guion bajo.',
  passwordRequired: 'La contraseña es obligatoria.',
  passwordMinLength: 'La contraseña debe tener al menos 8 caracteres.',
  passwordTooLong: 'La contraseña no puede superar los 200 caracteres.',
  fullNameRequired: 'El nombre completo es obligatorio.',
  fullNameTooLong: 'El nombre completo no puede superar los 120 caracteres.',
  fullNameInvalid: 'El nombre completo contiene caracteres no válidos.',
  roleRequired: 'El rol es obligatorio.',
  roleInvalid: 'El rol seleccionado no es válido.',
  roleNotAssignable: 'No puedes asignar ese rol.',
  currentPasswordRequired: 'La contraseña actual es obligatoria.',
  /** Same text as `IDENTITY_ERROR_MESSAGES.currentPasswordWrong`, next to the field. */
  currentPasswordWrong: 'La contraseña actual no es correcta.',
  newPasswordRequired: 'La nueva contraseña es obligatoria.',
  newPasswordMinLength: 'La nueva contraseña debe tener al menos 8 caracteres.',
  newPasswordTooLong: 'La nueva contraseña no puede superar los 200 caracteres.',
  branchNameRequired: 'El nombre de la sucursal es obligatorio.',
  branchNameTooLong: 'El nombre de la sucursal no puede superar los 80 caracteres.',
  branchNameInvalid: 'El nombre de la sucursal contiene caracteres no válidos.',
  branchAddressTooLong: 'La dirección no puede superar los 200 caracteres.',
  branchAddressInvalid: 'La dirección contiene caracteres no válidos.',
  branchPhoneTooLong: 'El teléfono no puede superar los 30 caracteres.',
  branchPhoneInvalid: 'El teléfono solo admite números, espacios y los signos +, -, ( y ).',
} as const;

/**
 * Body field a message belongs to: the setup and login inputs, plus the user
 * management and own-password ones.
 */
export type IdentityField =
  | 'businessName'
  | 'ownerFullName'
  | 'fullName'
  | 'username'
  | 'role'
  | 'password'
  | 'currentPassword'
  | 'newPassword'
  | 'name'
  | 'address'
  | 'phone';

/**
 * Every setup and login validation message, mapped to the input that produced
 * it. A message that is not listed here has no field to be shown next to, so
 * adding a validation rule means adding its message and this entry.
 */
export const IDENTITY_VALIDATION_FIELD_BY_MESSAGE: Readonly<Record<string, IdentityField>> = {
  [IDENTITY_VALIDATION_MESSAGES.businessNameRequired]: 'businessName',
  [IDENTITY_VALIDATION_MESSAGES.businessNameTooLong]: 'businessName',
  [IDENTITY_VALIDATION_MESSAGES.businessNameInvalid]: 'businessName',
  [IDENTITY_VALIDATION_MESSAGES.ownerFullNameRequired]: 'ownerFullName',
  [IDENTITY_VALIDATION_MESSAGES.ownerFullNameTooLong]: 'ownerFullName',
  [IDENTITY_VALIDATION_MESSAGES.ownerFullNameInvalid]: 'ownerFullName',
  [IDENTITY_VALIDATION_MESSAGES.usernameRequired]: 'username',
  [IDENTITY_VALIDATION_MESSAGES.usernameLength]: 'username',
  [IDENTITY_VALIDATION_MESSAGES.usernameInvalid]: 'username',
  [IDENTITY_VALIDATION_MESSAGES.passwordRequired]: 'password',
  [IDENTITY_VALIDATION_MESSAGES.passwordMinLength]: 'password',
  [IDENTITY_VALIDATION_MESSAGES.passwordTooLong]: 'password',
  [IDENTITY_VALIDATION_MESSAGES.fullNameRequired]: 'fullName',
  [IDENTITY_VALIDATION_MESSAGES.fullNameTooLong]: 'fullName',
  [IDENTITY_VALIDATION_MESSAGES.fullNameInvalid]: 'fullName',
  [IDENTITY_VALIDATION_MESSAGES.roleRequired]: 'role',
  [IDENTITY_VALIDATION_MESSAGES.roleInvalid]: 'role',
  [IDENTITY_VALIDATION_MESSAGES.roleNotAssignable]: 'role',
  [IDENTITY_VALIDATION_MESSAGES.currentPasswordRequired]: 'currentPassword',
  [IDENTITY_VALIDATION_MESSAGES.currentPasswordWrong]: 'currentPassword',
  [IDENTITY_VALIDATION_MESSAGES.newPasswordRequired]: 'newPassword',
  [IDENTITY_VALIDATION_MESSAGES.newPasswordMinLength]: 'newPassword',
  [IDENTITY_VALIDATION_MESSAGES.newPasswordTooLong]: 'newPassword',
  [IDENTITY_VALIDATION_MESSAGES.branchNameRequired]: 'name',
  [IDENTITY_VALIDATION_MESSAGES.branchNameTooLong]: 'name',
  [IDENTITY_VALIDATION_MESSAGES.branchNameInvalid]: 'name',
  [IDENTITY_VALIDATION_MESSAGES.branchAddressTooLong]: 'address',
  [IDENTITY_VALIDATION_MESSAGES.branchAddressInvalid]: 'address',
  [IDENTITY_VALIDATION_MESSAGES.branchPhoneTooLong]: 'phone',
  [IDENTITY_VALIDATION_MESSAGES.branchPhoneInvalid]: 'phone',
  // A duplicate branch name is a 409, not a validation error, and it still
  // belongs next to the name input (S35).
  [IDENTITY_ERROR_MESSAGES.branchNameTaken]: 'name',
  // A taken username is a 409, not a validation error, and it still belongs next
  // to the field that produced it (S21).
  [IDENTITY_ERROR_MESSAGES.usernameTaken]: 'username',
};
