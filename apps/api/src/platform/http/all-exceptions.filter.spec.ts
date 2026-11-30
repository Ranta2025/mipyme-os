import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
  type ArgumentsHost,
  type HttpServer,
} from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { IDENTITY_ERROR_MESSAGES, type ApiErrorEnvelope } from '@mipyme-os/contracts';
import type { LogLevel } from '../config/app.config';
import { JsonLoggerService, type LogSink } from '../logging/json-logger.service';
import { runWithRequestContext } from '../logging/request-context';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { ApiErrorException } from './api-error.exception';

interface CapturedLine {
  readonly level: LogLevel;
  readonly entry: Record<string, unknown>;
}

function captureLogger(): { logger: JsonLoggerService; lines: CapturedLine[] } {
  const lines: CapturedLine[] = [];
  const sink: LogSink = {
    write: (line, level) => {
      const parsed: unknown = JSON.parse(line);
      lines.push({
        level,
        entry:
          typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {},
      });
    },
  };
  return { logger: new JsonLoggerService('debug', sink), lines };
}

interface RenderedReply {
  status?: number;
  body?: unknown;
}

/**
 * The filter talks to the HTTP adapter through Nest, so the fake stands in for
 * that boundary and records the reply instead of writing a response.
 */
function setup(headers: Record<string, string> = {}): {
  filter: AllExceptionsFilter;
  reply: RenderedReply;
  host: ArgumentsHost;
  lines: CapturedLine[];
} {
  const reply: RenderedReply = {};
  const adapter = {
    reply: (_response: unknown, body: unknown, status?: number) => {
      reply.body = body;
      reply.status = status;
      return undefined;
    },
  } as unknown as HttpServer;
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ method: 'POST', url: '/api/v1/caja', headers }),
      getResponse: () => ({}),
    }),
  } as unknown as ArgumentsHost;
  const { logger, lines } = captureLogger();
  const adapterHost = { httpAdapter: adapter } as unknown as HttpAdapterHost;

  return { filter: new AllExceptionsFilter(adapterHost, logger), reply, host, lines };
}

describe('AllExceptionsFilter', () => {
  it('maps an unknown error to a stable 500 envelope without internals', () => {
    const { filter, reply, host, lines } = setup();

    filter.catch(new Error('conexión rechazada a postgres://usuario:clave@db'), host);

    expect(reply.status).toBe(500);
    const envelope = reply.body as ApiErrorEnvelope;
    expect(envelope).toMatchObject({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Ocurrió un error inesperado. Inténtalo de nuevo más tarde.',
      },
    });
    expect(Object.keys(envelope.error)).toEqual(['code', 'message', 'requestId']);
    const serialized = JSON.stringify(reply.body);
    expect(serialized).not.toContain('postgres://');
    expect(serialized).not.toContain('stack');
    expect(lines[0]!.level).toBe('error');
    expect(lines[0]!.entry['msg']).toBe('http.error');
    // The log says what kind of failure it was, never what it was made of: the
    // message of a driver error carries the SQL and its parameters (S6).
    expect(lines[0]!.entry).toMatchObject({
      code: 'INTERNAL_ERROR',
      statusCode: 500,
      errorClass: 'Error',
    });
    expect(lines[0]!.entry['stack']).toBeUndefined();
    expect(lines[0]!.entry['error']).toBeUndefined();
    expect(JSON.stringify(lines[0]!.entry)).not.toContain('postgres://');
    expect(JSON.stringify(lines[0]!.entry)).not.toContain('conexión rechazada');
  });

  it('adds the safe database error code of a failed statement to the 500 log (S24)', () => {
    const { filter, reply, host, lines } = setup();

    // The drizzle adapter wraps the driver error, so the SQLSTATE lives in the
    // cause and the SQL and its parameters live in the wrapper's message.
    const driverError = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
      detail: 'Key (token_hash)=(hash-secreto) already exists.',
    });
    const wrapped = new Error(
      `Failed query: insert into "identity_session" ("token_hash") values ($1) params: hash-secreto`,
      { cause: driverError },
    );

    filter.catch(wrapped, host);

    expect(reply.status).toBe(500);
    // The code is what an operator needs to tell a unique violation from a lost
    // connection; the SQL, its parameters and the driver message stay out.
    expect(lines[0]!.entry).toMatchObject({
      code: 'INTERNAL_ERROR',
      statusCode: 500,
      errorClass: 'Error',
      databaseErrorCode: '23505',
    });
    const serialized = JSON.stringify(lines[0]!.entry);
    expect(serialized).not.toContain('hash-secreto');
    expect(serialized).not.toContain('duplicate key');
    expect(serialized).not.toContain('identity_session');
  });

  it('never reports a node system error code as a database error code (S24)', () => {
    const { filter, host, lines } = setup();

    filter.catch(
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' }),
      host,
    );

    expect(lines[0]!.entry['databaseErrorCode']).toBeUndefined();
    expect(JSON.stringify(lines[0]!.entry)).not.toContain('ECONNREFUSED');
  });

  it('keeps the request id from the request context', () => {
    const { filter, reply, host } = setup();

    runWithRequestContext({ requestId: 'ctx-12345678' }, () => {
      filter.catch(new Error('boom'), host);
    });

    expect((reply.body as ApiErrorEnvelope).error.requestId).toBe('ctx-12345678');
  });

  it('uses the incoming request id header when no context exists', () => {
    const { filter, reply, host } = setup({ 'x-request-id': 'header-12345678' });

    filter.catch(new Error('boom'), host);

    expect((reply.body as ApiErrorEnvelope).error.requestId).toBe('header-12345678');
  });

  it('maps a 404 to a Spanish envelope with a stable code', () => {
    const { filter, reply, host } = setup();

    filter.catch(new NotFoundException('Cannot GET /api/v1/nada'), host);

    expect(reply.status).toBe(404);
    expect(reply.body).toMatchObject({
      error: { code: 'NOT_FOUND', message: 'El recurso solicitado no existe.' },
    });
  });

  it('maps validation errors to 400 with the field details of the validator', () => {
    const { filter, reply, host } = setup();

    filter.catch(
      new BadRequestException(['El nombre es obligatorio', 'El precio debe ser positivo']),
      host,
    );

    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'La solicitud tiene datos inválidos.',
        details: ['El nombre es obligatorio', 'El precio debe ser positivo'],
      },
    });
  });

  it('never copies an exception message into the envelope: it can quote the request (S6)', () => {
    const { filter, reply, host } = setup();

    // Express wraps a malformed body in a SyntaxError whose message contains the
    // body verbatim, and Nest rethrows it as a BadRequestException.
    filter.catch(
      new BadRequestException(`Unexpected token 'H', "{"password":Hunter2SECRET}" is not valid JSON`),
      host,
    );

    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({
      error: { code: 'BAD_REQUEST', message: 'La solicitud tiene datos inválidos.' },
    });
    expect(JSON.stringify(reply.body)).not.toContain('Hunter2');
  });

  it('does not label a non-400 array message as a validation error (S25)', () => {
    const cases = [
      [new UnauthorizedException(['El nombre es obligatorio']), 401, 'UNAUTHORIZED'],
      [new ForbiddenException(['El nombre es obligatorio']), 403, 'FORBIDDEN'],
      [new NotFoundException(['El nombre es obligatorio']), 404, 'NOT_FOUND'],
      [new ConflictException(['El nombre es obligatorio']), 409, 'CONFLICT'],
      [new UnprocessableEntityException(['El nombre es obligatorio']), 422, 'UNPROCESSABLE_ENTITY'],
    ] as const;

    for (const [exception, status, code] of cases) {
      const { filter, reply, host } = setup();
      // The Nest exception classes wrap an array into `{ message: [...] }`, and
      // only a 400 is a rejected body: every other status keeps its own stable
      // code and never borrows `VALIDATION_ERROR` (S25).
      filter.catch(exception, host);

      expect(reply.status).toBe(status);
      const envelope = reply.body as ApiErrorEnvelope;
      expect(envelope.error.code).toBe(code);
      expect(envelope.error.details).toBeUndefined();
      expect(JSON.stringify(envelope)).not.toContain('El nombre es obligatorio');
    }

    const { filter, reply, host } = setup();
    filter.catch(new InternalServerErrorException(['algo interno']), host);
    const envelope = reply.body as ApiErrorEnvelope;
    expect(reply.status).toBe(500);
    expect(envelope.error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Ocurrió un error inesperado. Inténtalo de nuevo más tarde.',
    });
    expect(envelope.error.details).toBeUndefined();
  });

  it('keeps the stable code and message of a domain exception, without its text', () => {
    const { filter, reply, host } = setup();

    filter.catch(new ConflictException('El turno de caja ya está cerrado'), host);

    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({
      error: {
        code: 'CONFLICT',
        message: 'La operación entra en conflicto con el estado actual.',
      },
    });
    expect((reply.body as ApiErrorEnvelope).error.details).toBeUndefined();
  });

  it('never throws when the thrown value is not an Error', () => {
    const { filter, reply, host } = setup();

    filter.catch('algo raro', host);

    expect(reply.status).toBe(500);
    expect((reply.body as ApiErrorEnvelope).error.code).toBe('INTERNAL_ERROR');
  });

  it('sends the field errors of a rejected body next to the flat details (S3)', () => {
    const { filter, reply, host } = setup();

    filter.catch(
      new ApiErrorException(
        400,
        {
          code: 'VALIDATION_ERROR',
          message: 'La solicitud tiene datos inválidos.',
        },
        ['La contraseña debe tener al menos 8 caracteres.'],
        [{ field: 'password', message: 'La contraseña debe tener al menos 8 caracteres.' }],
      ),
      host,
    );

    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
        details: ['La contraseña debe tener al menos 8 caracteres.'],
        fieldErrors: [
          { field: 'password', message: 'La contraseña debe tener al menos 8 caracteres.' },
        ],
      },
    });
  });

  it('keeps the code and the exact message of an explicit api error (identity contract)', () => {
    const { filter, reply, host } = setup();

    filter.catch(
      new ApiErrorException(409, {
        code: 'CONFLICT',
        message: IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted,
      }),
      host,
    );

    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({
      error: {
        code: 'CONFLICT',
        message: IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted,
      },
    });
    expect(Object.keys((reply.body as ApiErrorEnvelope).error)).toEqual([
      'code',
      'message',
      'requestId',
    ]);
  });
});
