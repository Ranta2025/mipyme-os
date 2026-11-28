/**
 * Port at the only real boundary of the health check: the database socket.
 *
 * The step-4 spike decides Prisma or Drizzle, so no repository exists yet. This
 * port exists so the health use case can be tested with a fake, and so the
 * adapter can be replaced by the real driver probe without touching the API
 * contract.
 */

export type DatabaseDownReason =
  | 'unreachable'
  | 'timeout'
  | 'rejected'
  | 'invalid-url'
  | 'unexpected-response';

export type DatabaseProbeResult =
  | { readonly status: 'up'; readonly latencyMs: number }
  | { readonly status: 'down'; readonly reason: DatabaseDownReason; readonly latencyMs: number };

export abstract class DatabaseProbe {
  abstract check(): Promise<DatabaseProbeResult>;
}
