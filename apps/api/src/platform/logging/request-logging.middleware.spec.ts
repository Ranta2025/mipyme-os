import { describe, expect, it } from 'vitest';
import type { LogLevel } from '../config/app.config';
import { JsonLoggerService, type LogSink } from './json-logger.service';
import {
  type HttpRequestLike,
  type HttpResponseLike,
  RequestLoggingMiddleware,
  REQUEST_ID_HEADER,
} from './request-logging.middleware';
import { currentRequestId } from './request-context';

interface CapturedLine {
  readonly level: LogLevel;
  readonly entry: Record<string, unknown>;
}

function captureLogger(level: LogLevel = 'info'): { logger: JsonLoggerService; lines: CapturedLine[] } {
  const lines: CapturedLine[] = [];
  const sink: LogSink = {
    write: (line, writtenLevel) => {
      const parsed: unknown = JSON.parse(line);
      lines.push({
        level: writtenLevel,
        entry: typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {},
      });
    },
  };
  return { logger: new JsonLoggerService(level, sink), lines };
}

interface FakeResponse extends HttpResponseLike {
  readonly headers: Record<string, string>;
  finish(): void;
}

function fakeResponse(): FakeResponse {
  const listeners: (() => void)[] = [];
  const headers: Record<string, string> = {};
  return {
    statusCode: 200,
    headers,
    setHeader(name, value) {
      headers[name] = value;
    },
    on(event, listener) {
      if (event === 'finish') {
        listeners.push(listener);
      }
    },
    finish() {
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

function fakeRequest(headers: Record<string, string> = {}): HttpRequestLike {
  return { method: 'GET', url: '/api/v1/health?x=1', headers };
}

describe('RequestLoggingMiddleware', () => {
  it('writes a JSON request event with request id, path, status and latency', () => {
    const { logger, lines } = captureLogger();
    const times = [1000, 1042];
    const middleware = new RequestLoggingMiddleware(logger, () => times.shift() ?? 0);
    const response = fakeResponse();

    middleware.use(fakeRequest(), response, () => undefined);
    response.statusCode = 200;
    response.finish();

    expect(lines).toHaveLength(1);
    expect(lines[0]!.level).toBe('info');
    expect(lines[0]!.entry).toMatchObject({
      msg: 'http.request',
      method: 'GET',
      path: '/api/v1/health?x=1',
      statusCode: 200,
      durationMs: 42,
    });
    expect(typeof lines[0]!.entry['requestId']).toBe('string');
  });

  it('always answers with the request id header', () => {
    const { logger } = captureLogger();
    const middleware = new RequestLoggingMiddleware(logger);
    const response = fakeResponse();

    middleware.use(fakeRequest(), response, () => undefined);

    expect(response.headers[REQUEST_ID_HEADER]).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('reuses a valid incoming request id so logs can be correlated across services', () => {
    const { logger, lines } = captureLogger();
    const middleware = new RequestLoggingMiddleware(logger);
    const response = fakeResponse();
    const incoming = 'abc12345-0000-4000-8000-00000000abcd';

    middleware.use(fakeRequest({ [REQUEST_ID_HEADER]: incoming }), response, () => undefined);
    response.finish();

    expect(response.headers[REQUEST_ID_HEADER]).toBe(incoming);
    expect(lines[0]!.entry['requestId']).toBe(incoming);
  });

  it('replaces an unsafe incoming request id instead of trusting it', () => {
    const { logger } = captureLogger();
    const middleware = new RequestLoggingMiddleware(logger);
    const response = fakeResponse();

    middleware.use(fakeRequest({ [REQUEST_ID_HEADER]: 'id con espacios y saltos\n' }), response, () => undefined);

    expect(response.headers[REQUEST_ID_HEADER]).not.toContain(' ');
    expect(response.headers[REQUEST_ID_HEADER]).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('exposes the request id to the rest of the request through the async context', () => {
    const { logger } = captureLogger();
    const middleware = new RequestLoggingMiddleware(logger);
    const response = fakeResponse();
    let seen: string | undefined;

    middleware.use(fakeRequest(), response, () => {
      seen = currentRequestId();
    });

    expect(seen).toBe(response.headers[REQUEST_ID_HEADER]);
    expect(currentRequestId()).toBeUndefined();
  });

  it('logs server errors at error level so alerts do not depend on parsing the status', () => {
    const { logger, lines } = captureLogger();
    const middleware = new RequestLoggingMiddleware(logger);
    const response = fakeResponse();

    middleware.use(fakeRequest(), response, () => undefined);
    response.statusCode = 500;
    response.finish();

    expect(lines[0]!.level).toBe('error');
  });
});
