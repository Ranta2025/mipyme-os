import {
  BACKUP_FAILURE_CODES,
  BACKUP_STATES,
  BACKUP_STATUS_API_PATH,
  IDENTITY_AUDIT_EVENTS,
  IDENTITY_PATHS,
  identityBranchPath,
  identityUserPath,
  type ApiErrorEnvelope,
  type AuditBranchRef,
  type AuditEvent,
  type AuditListQuery,
  type AuditListResponse,
  type AuditLogEntry,
  type AuditUserRef,
  type BackupFailureCode,
  type BackupState,
  type BackupStatusResponse,
  type BranchListResponse,
  type BranchResponse,
  type BranchSummary,
  type ChangeOwnPasswordRequest,
  type CreateBranchRequest,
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
  type UpdateBranchRequest,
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

/**
 * Transport of the branch endpoints (S37, S39).
 *
 * The business never travels in a request (S5): the session decides which
 * branches these calls see, and a branch of another business answers 404.
 */
export interface BranchClient {
  readonly listBranches: () => Promise<ApiResult<BranchListResponse>>;
  readonly createBranch: (input: CreateBranchRequest) => Promise<ApiResult<BranchResponse>>;
  readonly updateBranch: (
    branchId: string,
    input: UpdateBranchRequest,
  ) => Promise<ApiResult<BranchResponse>>;
  readonly deactivateBranch: (branchId: string) => Promise<ApiResult<BranchResponse>>;
  readonly reactivateBranch: (branchId: string) => Promise<ApiResult<BranchResponse>>;
}

/** Transport of the read-only audit trail of S40, shown by the screen of S42. */
export interface AuditClient {
  /** One page, newest first; `cursor` comes back unchanged from `nextCursor`. */
  readonly listAudit: (query?: AuditListQuery) => Promise<ApiResult<AuditListResponse>>;
}

/**
 * Transport of `GET /api/v1/backups/status` (S51), shown by the screen of S52.
 *
 * One read of the status file: there is no trigger, no dump and no restore on
 * this client. The panel only renders the state the API answered.
 */
export interface BackupClient {
  readonly getBackupStatus: () => Promise<ApiResult<BackupStatusResponse>>;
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

function isBranchSummary(value: unknown): value is BranchSummary {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['name'] === 'string' &&
    (value['address'] === null || typeof value['address'] === 'string') &&
    (value['phone'] === null || typeof value['phone'] === 'string') &&
    typeof value['isActive'] === 'boolean' &&
    typeof value['isMain'] === 'boolean'
  );
}

/** Guards a branch list read: a foreign row never reaches the branches screen (S39). */
export function isBranchListResponse(value: unknown): value is BranchListResponse {
  return (
    isRecord(value) && Array.isArray(value['branches']) && value['branches'].every(isBranchSummary)
  );
}

/** Guards the body of a create, edit, deactivate or reactivate call (S37). */
export function isBranchResponse(value: unknown): value is BranchResponse {
  return isRecord(value) && isBranchSummary(value['branch']);
}

const AUDIT_EVENT_SET: ReadonlySet<string> = new Set(IDENTITY_AUDIT_EVENTS);

function isAuditEvent(value: unknown): value is AuditEvent {
  return typeof value === 'string' && AUDIT_EVENT_SET.has(value);
}

function isAuditUserRef(value: unknown): value is AuditUserRef {
  return (
    isRecord(value) && typeof value['name'] === 'string' && typeof value['username'] === 'string'
  );
}

function isAuditBranchRef(value: unknown): value is AuditBranchRef {
  return isRecord(value) && typeof value['id'] === 'string' && typeof value['name'] === 'string';
}

/**
 * Guards one row of the trail (S40): an unknown event or a role outside the
 * contract never becomes a row the screen would describe in Spanish.
 */
export function isAuditLogEntry(value: unknown): value is AuditLogEntry {
  return (
    isRecord(value) &&
    isAuditEvent(value['event']) &&
    typeof value['occurredAt'] === 'string' &&
    (value['actor'] === null || isAuditUserRef(value['actor'])) &&
    (value['targetUser'] === null || isAuditUserRef(value['targetUser'])) &&
    (value['oldRole'] === null || isUserRole(value['oldRole'])) &&
    (value['newRole'] === null || isUserRole(value['newRole'])) &&
    (value['branch'] === null || isAuditBranchRef(value['branch'])) &&
    (value['attemptedUsername'] === null || typeof value['attemptedUsername'] === 'string') &&
    (value['address'] === null || typeof value['address'] === 'string')
  );
}

/** Guards one page of the trail: entries of the closed set and an opaque cursor or none. */
export function isAuditListResponse(value: unknown): value is AuditListResponse {
  return (
    isRecord(value) &&
    Array.isArray(value['entries']) &&
    value['entries'].every(isAuditLogEntry) &&
    (value['nextCursor'] === null || typeof value['nextCursor'] === 'string')
  );
}

const BACKUP_STATE_SET: ReadonlySet<string> = new Set(BACKUP_STATES);
const BACKUP_FAILURE_CODE_SET: ReadonlySet<string> = new Set(BACKUP_FAILURE_CODES);

function isBackupState(value: unknown): value is BackupState {
  return typeof value === 'string' && BACKUP_STATE_SET.has(value);
}

function isBackupFailureCode(value: unknown): value is BackupFailureCode {
  return typeof value === 'string' && BACKUP_FAILURE_CODE_SET.has(value);
}

/**
 * Guards the body of S51: one state of the closed set, instants or `null`, a
 * non-negative size or `null`, and a failure code of the fixed set or `null`.
 * A body outside the contract never becomes a state the screen would describe.
 */
export function isBackupStatusResponse(value: unknown): value is BackupStatusResponse {
  if (!isRecord(value) || !isBackupState(value['state'])) {
    return false;
  }
  const lastAttemptAt = value['lastAttemptAt'];
  const lastSuccessAt = value['lastSuccessAt'];
  const sizeBytes = value['sizeBytes'];
  const failureCode = value['failureCode'];
  return (
    (lastAttemptAt === null || typeof lastAttemptAt === 'string') &&
    (lastSuccessAt === null || typeof lastSuccessAt === 'string') &&
    (sizeBytes === null ||
      (typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) && sizeBytes >= 0)) &&
    (failureCode === null || isBackupFailureCode(failureCode))
  );
}

/**
 * Path of one page of the trail, filters included. Only what the caller set is
 * sent, so an untouched form sends no query at all and the API keeps its
 * default of hiding `attempt_throttled` (S41).
 *
 * Event types travel as one repeated `events` parameter; the screen never
 * builds a cursor, it only echoes the one it received.
 */
export function auditListPath(query: AuditListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.from !== undefined) {
    params.append('from', query.from);
  }
  if (query.to !== undefined) {
    params.append('to', query.to);
  }
  for (const event of query.events ?? []) {
    params.append('events', event);
  }
  if (query.userId !== undefined) {
    params.append('userId', query.userId);
  }
  if (query.cursor !== undefined) {
    params.append('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    params.append('limit', String(query.limit));
  }
  const search = params.toString();
  return search === '' ? IDENTITY_PATHS.audit : `${IDENTITY_PATHS.audit}?${search}`;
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
      requestJson<UserListResponse>(
        IDENTITY_PATHS.users,
        { method: 'GET' },
        options,
        isUserListResponse,
      ),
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

export function createBranchClient(options: IdentityClientOptions = {}): BranchClient {
  return {
    listBranches: () =>
      requestJson<BranchListResponse>(
        IDENTITY_PATHS.branches,
        { method: 'GET' },
        options,
        isBranchListResponse,
      ),
    createBranch: (input) =>
      requestJson<BranchResponse>(
        IDENTITY_PATHS.branches,
        { method: 'POST', body: JSON.stringify(input) },
        options,
        isBranchResponse,
      ),
    updateBranch: (branchId, input) =>
      requestJson<BranchResponse>(
        identityBranchPath(branchId),
        { method: 'PATCH', body: JSON.stringify(input) },
        options,
        isBranchResponse,
      ),
    deactivateBranch: (branchId) =>
      requestJson<BranchResponse>(
        identityBranchPath(branchId, 'deactivate'),
        { method: 'POST' },
        options,
        isBranchResponse,
      ),
    reactivateBranch: (branchId) =>
      requestJson<BranchResponse>(
        identityBranchPath(branchId, 'reactivate'),
        { method: 'POST' },
        options,
        isBranchResponse,
      ),
  };
}

export function createAuditClient(options: IdentityClientOptions = {}): AuditClient {
  return {
    listAudit: (query = {}) =>
      requestJson<AuditListResponse>(
        auditListPath(query),
        { method: 'GET' },
        options,
        isAuditListResponse,
      ),
  };
}

export function createBackupClient(options: IdentityClientOptions = {}): BackupClient {
  return {
    getBackupStatus: () =>
      requestJson<BackupStatusResponse>(
        BACKUP_STATUS_API_PATH,
        { method: 'GET' },
        options,
        isBackupStatusResponse,
      ),
  };
}
