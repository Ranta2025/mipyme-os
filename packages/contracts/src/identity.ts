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
} as const;

/** Any path `IDENTITY_PATHS` maps to. */
export type IdentityPath = (typeof IDENTITY_PATHS)[keyof typeof IDENTITY_PATHS];

/**
 * Roles of the install. Block 1 only creates the `owner`; the others arrive
 * with user management, so the web must already display them.
 */
export type UserRole = 'owner' | 'admin' | 'cashier' | 'warehouse';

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
} as const;

/** Body field a validation message belongs to. */
export type IdentityField = 'businessName' | 'ownerFullName' | 'username' | 'password';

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
};
