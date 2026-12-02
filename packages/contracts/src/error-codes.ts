/**
 * Stable machine-readable codes of `ApiErrorEnvelope`.
 *
 * The client switches on the code, never on the Spanish `message`, and a code
 * never changes for a given situation. Only the codes the identity endpoints
 * (setup, login, logout, current session) can produce are listed here; the rest
 * of the platform codes, including the `HTTP_<status>` fallback, stay owned by
 * the API error envelope.
 */
export const IDENTITY_ERROR_CODES = {
  /** Setup after the install already has a business (HTTP 409). */
  setupAlreadyCompleted: 'CONFLICT',
  /** Wrong user or wrong password: one status and one message (HTTP 401). */
  invalidCredentials: 'UNAUTHORIZED',
  /** No session, or an expired or revoked one (HTTP 401). */
  unauthenticated: 'UNAUTHORIZED',
  /** Inactive user: answers like a wrong password so accounts cannot be probed (HTTP 401). */
  inactiveUser: 'UNAUTHORIZED',
  /** Too many failed logins for one username or from one address (HTTP 429). */
  throttled: 'TOO_MANY_REQUESTS',
  /** State-changing request whose `Origin` is not the app's own (HTTP 403). */
  foreignOrigin: 'FORBIDDEN',
  /** Signed in, but the role does not have the capability the endpoint needs (HTTP 403). */
  forbidden: 'FORBIDDEN',
  /** Target user of a manager action, outside the session's business (HTTP 404). */
  notFound: 'NOT_FOUND',
  /** Username already taken, ignoring case and including deactivated users (HTTP 409). */
  usernameTaken: 'CONFLICT',
  /** Branch name already taken inside the business, ignoring case (HTTP 409, S35). */
  branchNameTaken: 'CONFLICT',
  /** Branch of the session's business not found; one of another business answers the same (HTTP 404, S37). */
  branchNotFound: 'NOT_FOUND',
  /** The main branch cannot be deactivated, so a business always keeps one (HTTP 409, S35). */
  mainBranchCannotBeDeactivated: 'CONFLICT',
  /** Rejected user-management body, including a wrong current password (HTTP 400). */
  validation: 'VALIDATION_ERROR',
} as const;

/** Any code `IDENTITY_ERROR_CODES` maps to. */
export type IdentityErrorCode = (typeof IDENTITY_ERROR_CODES)[keyof typeof IDENTITY_ERROR_CODES];
