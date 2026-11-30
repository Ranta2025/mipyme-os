import {
  IDENTITY_PATHS,
  identityUserPath,
  type ApiErrorEnvelope,
  type ChangeOwnPasswordRequest,
  type CreateUserRequest,
  type FieldError,
  type LoginRequest,
  type LoginResponse,
  type LogoutResponse,
  type PasswordChangedResponse,
  type ResetUserPasswordRequest,
  type SessionResponse,
  type SetupRequest,
  type SetupResponse,
  type SetupStatusResponse,
  type UpdateUserRequest,
  type UserListResponse,
  type UserResponse,
  type UserRole,
  type UserSummary,
} from '@mipyme-os/contracts';
import { type ApiResult, type HttpFailure } from './api-result';

/**
 * Transport for the identity endpoints of `packages/contracts`.
 *
 * Every call resolves to an `ApiResult`, never rejects: a network error becomes
 * `{ kind: 'unreachable' }`, so the screens can tell "the server is down" from
 * "your password is wrong" (S8). The session cookie is HttpOnly and same-origin,
 * so no call sends or stores a token.
 */
export interface IdentityClient {
  session(): Promise<ApiResult<SessionResponse>>;
  setupStatus(): Promise<ApiResult<SetupStatusResponse>>;
  setup(input: SetupRequest): Promise<ApiResult<SetupResponse>>;
  login(input: LoginRequest): Promise<ApiResult<LoginResponse>>;
  logout(): Promise<ApiResult<LogoutResponse>>;
}

/**
 * Transport of the user-management and own-password endpoints (S10-S15, S17).
 *
 * Separate from `IdentityClient` on purpose: the session provider only needs
 * setup, login, logout and the session, while the Ajustes screens own the
 * manager actions. Both talk through the same `requestJson`, so an unreachable
 * API and an error envelope are reported the same way on every screen.
 */
export interface UserManagementClient {
  readonly listUsers: () => Promise<ApiResult<UserListResponse>>;
  readonly createUser: (input: CreateUserRequest) => Promise<ApiResult<UserResponse>>;
  readonly updateUser: (
    userId: string,
    input: UpdateUserRequest,
  ) => Promise<ApiResult<UserResponse>>;
  readonly deactivateUser: (userId: string) => Promise<ApiResult<UserResponse>>;
  readonly reactivateUser: (userId: string) => Promise<ApiResult<UserResponse>>;
  readonly resetUserPassword: (
    userId: string,
    input: ResetUserPasswordRequest,
  ) => Promise<ApiResult<PasswordChangedResponse>>;
  readonly changeOwnPassword: (
    input: ChangeOwnPasswordRequest,
  ) => Promise<ApiResult<PasswordChangedResponse>>;
}

export interface IdentityClientOptions {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  /** Absolute API origin; the app resolves `VITE_API_BASE_URL` when omitted. */
  readonly baseUrl?: string;
}

const DEFAULT_TIMEOUT_MS = 5_000;

/** Marker of a 2xx answer whose body is not JSON: distinct from a network failure. */
const NOT_JSON = Symbol('not-json');

/**
 * Reads the body of a successful answer. A body that is not JSON says nothing
 * about the connection, only that the answer cannot be used (S26).
 */
async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return NOT_JSON;
  }
}

/**
 * Statuses only a gateway or proxy answers, never the API itself (S8):
 * no envelope of ours can come with them, so the panel reports an unreachable
 * API instead of blaming the data the user typed.
 */
const GATEWAY_FAILURE_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * Absolute in production (`VITE_API_BASE_URL`), relative in development so the
 * Vite proxy serves same-origin `/api` requests and no CORS is needed.
 */
export function identityUrl(path: string, baseUrl?: string): string {
  const configured: unknown = baseUrl ?? import.meta.env['VITE_API_BASE_URL'];
  const base = typeof configured === 'string' ? configured.trim().replace(/\/$/, '') : '';
  return `${base}${path}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isUserRole(value: unknown): value is UserRole {
  return value === 'owner' || value === 'admin' || value === 'cashier' || value === 'warehouse';
}

/** Guards the body of a session read: a foreign body never becomes a session. */
export function isSessionResponse(value: unknown): value is SessionResponse {
  if (!isRecord(value)) {
    return false;
  }
  const user = value['user'];
  const business = value['business'];
  return (
    isRecord(user) &&
    typeof user['id'] === 'string' &&
    typeof user['fullName'] === 'string' &&
    typeof user['username'] === 'string' &&
    isUserRole(user['role']) &&
    isRecord(business) &&
    typeof business['id'] === 'string' &&
    typeof business['name'] === 'string'
  );
}

function isUserSummary(value: unknown): value is UserSummary {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['fullName'] === 'string' &&
    typeof value['username'] === 'string' &&
    isUserRole(value['role']) &&
    typeof value['isActive'] === 'boolean'
  );
}

/** Guards a user list read: a foreign row never reaches the management screen. */
export function isUserListResponse(value: unknown): value is UserListResponse {
  return isRecord(value) && Array.isArray(value['users']) && value['users'].every(isUserSummary);
}

/** Guards the body of a create, edit, deactivate or reactivate call (S10). */
export function isUserResponse(value: unknown): value is UserResponse {
  return isRecord(value) && isUserSummary(value['user']);
}

/** Guards the body of a password change or reset: the new password never comes back (S6). */
export function isPasswordChangedResponse(value: unknown): value is PasswordChangedResponse {
  return isRecord(value) && value['passwordChanged'] === true;
}

function isApiErrorEnvelope(value: unknown): value is ApiErrorEnvelope {
  if (!isRecord(value)) {
    return false;
  }
  const error = value['error'];
  return (
    isRecord(error) && typeof error['code'] === 'string' && typeof error['message'] === 'string'
  );
}

/**
 * `true` only for a list whose every entry pairs a string field with a string
 * message: a foreign or partial body never becomes a field error the screen
 * would render next to an input.
 */
function isFieldErrorArray(value: unknown): value is readonly FieldError[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry: unknown) =>
        isRecord(entry) &&
        typeof entry['field'] === 'string' &&
        typeof entry['message'] === 'string',
    )
  );
}

/**
 * `true` only for a list whose every entry is a string: the diagnostic details
 * of a foreign body never reach a screen as if they were messages (S26).
 */
function isDetailArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string');
}

async function toHttpFailure(response: Response): Promise<HttpFailure> {
  const fallback: HttpFailure = {
    kind: 'http',
    status: response.status,
    code: `HTTP_${response.status}`,
    message: '',
    details: [],
  };
  try {
    const body: unknown = await response.json();
    if (!isApiErrorEnvelope(body)) {
      return fallback;
    }
    const fieldErrors = body.error.fieldErrors;
    return {
      ...fallback,
      code: body.error.code,
      message: body.error.message,
      details: isDetailArray(body.error.details) ? body.error.details : [],
      ...(isFieldErrorArray(fieldErrors) && fieldErrors.length > 0 ? { fieldErrors } : {}),
    };
  } catch {
    return fallback;
  }
}

async function requestJson<T>(
  path: string,
  init: RequestInit,
  options: IdentityClientOptions,
  validate?: (value: unknown) => value is T,
): Promise<ApiResult<T>> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { ok: false, failure: { kind: 'unreachable' } };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetchImpl(identityUrl(path, options.baseUrl), {
      ...init,
      signal: controller.signal,
      // The session cookie is same-origin and HttpOnly: the browser attaches it.
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
    });
    if (!response.ok) {
      if (GATEWAY_FAILURE_STATUSES.has(response.status)) {
        return { ok: false, failure: { kind: 'unreachable' } };
      }
      return { ok: false, failure: await toHttpFailure(response) };
    }
    const body = await readJson(response);
    if (body === NOT_JSON) {
      // The API answered, so the connection is fine: no envelope our client
      // understands came back, which is `unexpected`, never `unreachable` (S26).
      return { ok: false, failure: { kind: 'unexpected' } };
    }
    if (validate !== undefined && !validate(body)) {
      return { ok: false, failure: { kind: 'unexpected' } };
    }
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, failure: { kind: 'unreachable' } };
  } finally {
    clearTimeout(timer);
  }
}

export function createIdentityClient(options: IdentityClientOptions = {}): IdentityClient {
  return {
    session: () => requestJson<SessionResponse>(IDENTITY_PATHS.session, { method: 'GET' }, options),
    setupStatus: () =>
      requestJson<SetupStatusResponse>(IDENTITY_PATHS.setupStatus, { method: 'GET' }, options),
    setup: (input) =>
      requestJson<SetupResponse>(
        IDENTITY_PATHS.setup,
        { method: 'POST', body: JSON.stringify(input) },
        options,
      ),
    login: (input) =>
      requestJson<LoginResponse>(
        IDENTITY_PATHS.login,
        { method: 'POST', body: JSON.stringify(input) },
        options,
      ),
    logout: () => requestJson<LogoutResponse>(IDENTITY_PATHS.logout, { method: 'POST' }, options),
  };
}

export function createUserManagementClient(
  options: IdentityClientOptions = {},
): UserManagementClient {
  return {
    listUsers: () =>
      requestJson<UserListResponse>(IDENTITY_PATHS.users, { method: 'GET' }, options, isUserListResponse),
    createUser: (input) =>
      requestJson<UserResponse>(
        IDENTITY_PATHS.users,
        { method: 'POST', body: JSON.stringify(input) },
        options,
        isUserResponse,
      ),
    updateUser: (userId, input) =>
      requestJson<UserResponse>(
        identityUserPath(userId),
        { method: 'PATCH', body: JSON.stringify(input) },
        options,
        isUserResponse,
      ),
    deactivateUser: (userId) =>
      requestJson<UserResponse>(
        identityUserPath(userId, 'deactivate'),
        { method: 'POST' },
        options,
        isUserResponse,
      ),
    reactivateUser: (userId) =>
      requestJson<UserResponse>(
        identityUserPath(userId, 'reactivate'),
        { method: 'POST' },
        options,
        isUserResponse,
      ),
    resetUserPassword: (userId, input) =>
      requestJson<PasswordChangedResponse>(
        identityUserPath(userId, 'password'),
        { method: 'POST', body: JSON.stringify(input) },
        options,
        isPasswordChangedResponse,
      ),
    changeOwnPassword: (input) =>
      requestJson<PasswordChangedResponse>(
        IDENTITY_PATHS.ownPassword,
        { method: 'POST', body: JSON.stringify(input) },
        options,
        isPasswordChangedResponse,
      ),
  };
}
