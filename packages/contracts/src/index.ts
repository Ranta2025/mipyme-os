/**
 * Shapes shared by the API and the web app.
 * Only transport-level types live here: no framework or database types.
 */

/**
 * Payload of the step-1 placeholder endpoint. The API replaced it with
 * `/api/v1/health` (see `HealthResponse`); the web placeholder screen still
 * imports it until the first product screen arrives (task T5).
 */
export interface ApiPlaceholderResponse {
  readonly app: string;
  readonly status: 'ok';
}

/**
 * Overall API status.
 * - `ok`: every dependency the API reports on is available.
 * - `degraded`: the API answers, but a dependency is not available.
 */
export type HealthStatus = 'ok' | 'degraded';

/** Status of a single dependency check. */
export type HealthCheckStatus = 'up' | 'down';

/** Result of one dependency check. `latencyMs` is the probe duration. */
export interface HealthCheck {
  readonly status: HealthCheckStatus;
  readonly latencyMs: number;
}

/** Body of `GET /api/v1/health`. Always returned with HTTP 200. */
export interface HealthResponse {
  readonly app: string;
  readonly status: HealthStatus;
  readonly uptimeSeconds: number;
  readonly checks: {
    readonly database: HealthCheck;
  };
}

/**
 * One rejected field of a request body: the screen shows `message` next to the
 * input the name points at, instead of collecting every message at the top of
 * the form.
 */
export interface FieldError {
  /** Name of the body field, as the request sends it (`password`, `username`, …). */
  readonly field: string;
  /** Spanish message for that field, the same text `details` carries. */
  readonly message: string;
}

/** Stable error envelope returned by every failing request. */
export interface ApiErrorEnvelope {
  readonly error: {
    /** Stable machine-readable code, for example `NOT_FOUND` or `INTERNAL_ERROR`. */
    readonly code: string;
    /** Spanish message safe to show to the user. */
    readonly message: string;
    /** Correlation id, also sent in the `x-request-id` response header. */
    readonly requestId: string;
    /** Diagnostic detail (for example the invalid fields of a rejected body). */
    readonly details?: readonly string[];
    /**
     * The same messages as `details`, each paired with the field it belongs to.
     * Optional and additive: `details` stays the flat list older clients read.
     */
    readonly fieldErrors?: readonly FieldError[];
  };
}

// Focused endpoint contracts, re-exported from the package root.
export * from './audit.js';
export * from './backups.js';
export * from './catalog.js';
export * from './error-codes.js';
export * from './identity.js';
export * from './inventory.js';
export * from './outbox.js';
export * from './prices.js';
