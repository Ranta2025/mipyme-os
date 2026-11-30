import { Catch, HttpException } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { FieldError } from '@mipyme-os/contracts';
import type { HttpAdapterHost } from '@nestjs/core';
import {
  buildErrorEnvelope,
  describeStatus,
  internalError,
  VALIDATION_ERROR,
  type ErrorDetail,
} from './error-envelope';
import { ApiErrorException } from './api-error.exception';
import type { JsonLoggerService } from '../logging/json-logger.service';
import { currentRequestId } from '../logging/request-context';
import { REQUEST_ID_HEADER, resolveRequestId } from '../logging/request-logging.middleware';

interface RequestLike {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
}

interface DescribedException {
  readonly status: number;
  readonly detail: ErrorDetail;
  readonly details?: readonly string[];
  readonly fieldErrors?: readonly FieldError[];
  /** Class of the thrown value, the only thing about it that is safe to log. */
  readonly errorClass: string;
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
 * Only the class of an exception is safe to log (S6).
 *
 * A framework or driver message can quote the request itself: Express's body
 * parser puts the malformed JSON — password included — inside its `SyntaxError`,
 * and the drizzle adapter wraps the SQL and its parameters, so the password hash
 * or the session token hash of a failed statement travels in
 * `Failed query: … params: …`. The envelope code, the status and the request id
 * are what an operator needs to find the line; the class says what kind of
 * failure it was, and none of the three can carry a secret.
 */
function errorClassOf(exception: unknown): string {
  if (exception instanceof Error) {
    return exception.constructor.name || exception.name || 'Error';
  }
  return exception === null ? 'null' : typeof exception;
}

export function describeException(exception: unknown): DescribedException {
  // An explicit api error already carries the code and the message the contract
  // fixes for that situation, so neither is re-derived from the status.
  if (exception instanceof ApiErrorException) {
    return {
      status: exception.getStatus(),
      detail: exception.detail,
      ...(exception.errorDetails !== undefined ? { details: exception.errorDetails } : {}),
      ...(exception.fieldErrors !== undefined ? { fieldErrors: exception.fieldErrors } : {}),
      errorClass: errorClassOf(exception),
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    // The messages of a rejected payload are our own Spanish validation text,
    // built from constants and field names, never from the body. Every other
    // exception message is dropped: it can quote the request (a malformed JSON
    // body appears verbatim in the parser's message), so it never reaches the
    // answer nor a log line (S6).
    //
    // Only a 400 is a rejected payload (S25): the Nest exceptions wrap a message
    // list into `{ message: [...] }` whatever their status, and a 409 or a 401
    // that happened to carry one keeps its own code and message instead of being
    // labelled `VALIDATION_ERROR`.
    const details = status === 400 ? validationDetails(exception.getResponse()) : undefined;
    return {
      status,
      detail: details !== undefined ? VALIDATION_ERROR : describeStatus(status),
      ...(details !== undefined ? { details } : {}),
      errorClass: errorClassOf(exception),
    };
  }

  return { status: 500, detail: internalError(), errorClass: errorClassOf(exception) };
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
      ...(described.fieldErrors !== undefined ? { fieldErrors: described.fieldErrors } : {}),
    });

    this.logger.record(described.status >= 500 ? 'error' : 'warn', 'http.error', {
      requestId,
      method: request.method,
      path: request.url,
      statusCode: described.status,
      code: described.detail.code,
      errorClass: described.errorClass,
    });

    this.adapterHost.httpAdapter.reply(response, envelope, described.status);
  }
}
