import { Catch, HttpException } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import {
  buildErrorEnvelope,
  describeStatus,
  internalError,
  type ErrorDetail,
  VALIDATION_ERROR,
} from './error-envelope';
import { ApiErrorException } from './api-error.exception';
import type { JsonLoggerService } from '../logging/json-logger.service';
import { currentRequestId } from '../logging/request-context';
import { REQUEST_ID_HEADER, resolveRequestId } from '../logging/request-logging.middleware';

/** What Nest's own router throws for an unmatched route, in English. */
const FRAMEWORK_ROUTE_MESSAGE = /^Cannot (?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) /;

interface RequestLike {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
}

interface DescribedException {
  readonly status: number;
  readonly detail: ErrorDetail;
  readonly details?: readonly string[];
  readonly stack?: string;
  readonly thrown?: string;
}

/** The messages of a rejected payload, when the thrown exception carries them. */
function validationDetails(payload: string | object): readonly string[] | undefined {
  if (typeof payload === 'string' || !Array.isArray((payload as { message?: unknown }).message)) {
    return undefined;
  }
  const messages = (payload as { message: unknown[] }).message.filter(
    (message): message is string => typeof message === 'string',
  );
  return messages.length > 0 ? messages : undefined;
}

/**
 * The exception's own message, unless it is framework text: Nest's router and
 * the default exceptions already produce English strings that must not reach a
 * Spanish UI, and the stable envelope message covers them.
 */
function customDetail(payload: string | object, status: number): string | undefined {
  if (typeof payload === 'string') {
    return payload.trim() === '' ? undefined : payload;
  }
  const message = (payload as { message?: unknown }).message;
  if (typeof message !== 'string' || message.trim() === '') {
    return undefined;
  }
  const statusText = (payload as { error?: unknown }).error;
  if (statusText === message || FRAMEWORK_ROUTE_MESSAGE.test(message)) {
    return undefined;
  }
  return describeStatus(status).message === message ? undefined : message;
}

export function describeException(exception: unknown): DescribedException {
  // An explicit api error already carries the code and the message the contract
  // fixes for that situation, so neither is re-derived from the status.
  if (exception instanceof ApiErrorException) {
    return {
      status: exception.getStatus(),
      detail: exception.detail,
      ...(exception.errorDetails !== undefined ? { details: exception.errorDetails } : {}),
      thrown: exception.detail.message,
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const payload = exception.getResponse();
    const details = validationDetails(payload);
    if (status === 400 && details !== undefined) {
      return { status, detail: VALIDATION_ERROR, details, thrown: details.join('; ') };
    }
    const detail = customDetail(payload, status);
    return {
      status,
      detail: describeStatus(status),
      ...(detail !== undefined ? { details: [detail], thrown: detail } : {}),
    };
  }

  return {
    status: 500,
    detail: internalError(),
    ...(exception instanceof Error
      ? { stack: exception.stack, thrown: `${exception.name}: ${exception.message}` }
      : { thrown: typeof exception === 'string' ? exception : 'valor no reconocido' }),
  };
}

/**
 * Single place where an exception becomes an HTTP answer, so no route can leak
 * a stack trace or invent its own error shape.
 *
 * It is constructed in `bootstrap.ts` with the real adapter host, the logger and
 * nothing else, which is why the unit test can pass fakes for both boundaries.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly logger: JsonLoggerService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<RequestLike>();
    const response = http.getResponse<unknown>();
    const requestId = currentRequestId() ?? resolveRequestId(request.headers[REQUEST_ID_HEADER]);
    const described = describeException(exception);

    const envelope = buildErrorEnvelope({
      code: described.detail.code,
      message: described.detail.message,
      requestId,
      ...(described.details !== undefined ? { details: described.details } : {}),
    });

    this.logger.record(described.status >= 500 ? 'error' : 'warn', 'http.error', {
      requestId,
      method: request.method,
      path: request.url,
      statusCode: described.status,
      code: described.detail.code,
      ...(described.thrown !== undefined ? { error: described.thrown } : {}),
      ...(described.stack !== undefined ? { stack: described.stack } : {}),
    });

    this.adapterHost.httpAdapter.reply(response, envelope, described.status);
  }
}
