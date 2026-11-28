import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { NestMiddleware } from '@nestjs/common';
import type { LogLevel } from '../config/app.config';
import type { JsonLoggerService } from './json-logger.service';
import { runWithRequestContext } from './request-context';

export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * A request id comes back from a client or a proxy, so it is only reused when it
 * looks safe: it ends up in logs and in a response header.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Structural views of the Express request/response. Keeping them local avoids
 * importing `express` types (the API never uses them directly) and lets the
 * unit test pass plain fakes.
 */
export interface HttpRequestLike {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
}

export interface HttpResponseLike {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  on(event: 'finish', listener: () => void): unknown;
}

export function resolveRequestId(header: string | string[] | undefined): string {
  const candidate = Array.isArray(header) ? header[0] : header;
  return candidate !== undefined && SAFE_REQUEST_ID.test(candidate) ? candidate : randomUUID();
}

function levelForStatus(statusCode: number): LogLevel {
  if (statusCode >= 500) {
    return 'error';
  }
  return statusCode >= 400 ? 'warn' : 'info';
}

/**
 * Gives every request an id (in the `x-request-id` response header and in the
 * async context) and writes one structured line per request with the method,
 * the path, the status and the latency.
 */
@Injectable()
export class RequestLoggingMiddleware implements NestMiddleware {
  constructor(
    private readonly logger: JsonLoggerService,
    private readonly now: () => number = Date.now,
  ) {}

  use(request: HttpRequestLike, response: HttpResponseLike, next: () => void): void {
    const requestId = resolveRequestId(request.headers[REQUEST_ID_HEADER]);
    const startedAt = this.now();
    response.setHeader(REQUEST_ID_HEADER, requestId);

    response.on('finish', () => {
      const statusCode = response.statusCode;
      this.logger.record(levelForStatus(statusCode), 'http.request', {
        requestId,
        method: request.method,
        path: request.url,
        statusCode,
        durationMs: this.now() - startedAt,
      });
    });

    runWithRequestContext({ requestId }, next);
  }
}
