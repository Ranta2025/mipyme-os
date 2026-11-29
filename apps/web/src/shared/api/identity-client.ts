import {
  IDENTITY_PATHS,
  type ApiErrorEnvelope,
  type FieldError,
  type LoginRequest,
  type LoginResponse,
  type LogoutResponse,
  type SessionResponse,
  type SetupRequest,
  type SetupResponse,
  type SetupStatusResponse,
  type UserRole,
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

export interface IdentityClientOptions {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  /** Absolute API origin; the app resolves `VITE_API_BASE_URL` when omitted. */
  readonly baseUrl?: string;
}

const DEFAULT_TIMEOUT_MS = 5_000;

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
      details: body.error.details ?? [],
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
    return { ok: true, data: (await response.json()) as T };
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
