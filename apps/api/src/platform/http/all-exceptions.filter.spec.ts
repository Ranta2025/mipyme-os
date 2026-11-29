import {
  BadRequestException,
  ConflictException,
  NotFoundException,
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
    expect(String(lines[0]!.entry['stack'])).toContain('conexión rechazada');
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

  it('keeps the message of a domain exception as detail, with the stable code and message', () => {
    const { filter, reply, host } = setup();

    filter.catch(new ConflictException('El turno de caja ya está cerrado'), host);

    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({
      error: {
        code: 'CONFLICT',
        message: 'La operación entra en conflicto con el estado actual.',
        details: ['El turno de caja ya está cerrado'],
      },
    });
  });

  it('never throws when the thrown value is not an Error', () => {
    const { filter, reply, host } = setup();

    filter.catch('algo raro', host);

    expect(reply.status).toBe(500);
    expect((reply.body as ApiErrorEnvelope).error.code).toBe('INTERNAL_ERROR');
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
