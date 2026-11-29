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
