import { BadRequestException, ConflictException, Controller, Get } from '@nestjs/common';
import type { ApiErrorEnvelope } from '@mipyme-os/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bootTestApp,
  closedPort,
  getJson,
  testConfig,
  type TestApp,
} from '../testing/app-harness.test-support';
import { Public } from './public-route';

/**
 * Controllers that only exist for this test: they force the two failure shapes
 * the filter must cover over a real HTTP request. They live here instead of in
 * `src/` so no diagnostic route ships with the API.
 *
 * They are marked public because the global session guard closes every route by
 * default (S5): these controllers exist to force a 500 and a 400, and a 401 from
 * the guard would hide the filter they test.
 */
@Public()
@Controller('boom')
class BoomController {
  @Get()
  boom(): never {
    throw new Error('conexión rechazada a postgres://usuario:clave@db');
  }
}

@Public()
@Controller('validacion')
class ValidationController {
  @Get()
  invalid(): never {
    throw new BadRequestException(['El nombre es obligatorio', 'El precio debe ser positivo']);
  }
}

@Public()
@Controller('conflicto')
class ConflictController {
  @Get()
  conflict(): never {
    throw new ConflictException(['El turno de caja ya está cerrado']);
  }
}

let app: TestApp | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function bootWithErrorRoutes(): Promise<TestApp> {
  const port = await closedPort();
  return await bootTestApp(
    testConfig({
      databaseUrl: `postgres://mipyme:clave@127.0.0.1:${port}/mipyme`,
      databaseProbeTimeoutMs: 200,
    }),
    [BoomController, ValidationController, ConflictController],
  );
}

describe('error envelope over HTTP', () => {
  it('answers an unexpected error with 500 and a stable Spanish envelope', async () => {
    app = await bootWithErrorRoutes();

    const response = await getJson(`${app.baseUrl}/api/v1/boom`);

    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toContain('application/json');
    const envelope = response.body as ApiErrorEnvelope;
    expect(envelope.error.code).toBe('INTERNAL_ERROR');
    expect(envelope.error.message).toBe(
      'Ocurrió un error inesperado. Inténtalo de nuevo más tarde.',
    );
    expect(envelope.error.requestId).toBe(response.headers.get('x-request-id'));
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain('postgres://');
    expect(serialized).not.toContain('stack');
    expect(serialized).not.toContain('at ');
  });

  it('answers a rejected body with 400 and the field details', async () => {
    app = await bootWithErrorRoutes();

    const response = await getJson(`${app.baseUrl}/api/v1/validacion`);

    expect(response.status).toBe(400);
    const envelope = response.body as ApiErrorEnvelope;
    expect(envelope.error.code).toBe('VALIDATION_ERROR');
    expect(envelope.error.message).toBe('La solicitud tiene datos inválidos.');
    expect(envelope.error.details).toEqual([
      'El nombre es obligatorio',
      'El precio debe ser positivo',
    ]);
  });

  it('does not label a non-400 message list as a validation error (S25)', async () => {
    app = await bootWithErrorRoutes();

    const response = await getJson(`${app.baseUrl}/api/v1/conflicto`);

    expect(response.status).toBe(409);
    const envelope = response.body as ApiErrorEnvelope;
    expect(envelope.error).toMatchObject({
      code: 'CONFLICT',
      message: 'La operación entra en conflicto con el estado actual.',
    });
    expect(envelope.error.details).toBeUndefined();
    expect(JSON.stringify(envelope)).not.toContain('El turno de caja ya está cerrado');
  });

  it('answers an unknown route with 404 and the same envelope', async () => {
    app = await bootWithErrorRoutes();

    const response = await getJson(`${app.baseUrl}/api/v1/no-existe`);

    expect(response.status).toBe(404);
    const envelope = response.body as ApiErrorEnvelope;
    expect(envelope.error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'El recurso solicitado no existe.',
    });
    expect(typeof envelope.error.requestId).toBe('string');
  });
});
