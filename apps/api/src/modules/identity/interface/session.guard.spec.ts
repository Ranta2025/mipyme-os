import { HttpException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IDENTITY_ERROR_MESSAGES } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import { PUBLIC_ROUTE_KEY } from '../../../platform/http/public-route';
import type { AuthenticatedSession, SessionService } from '../application/session.service';
import { PERMISSION_ROUTE_KEY, type RouteDeclaration } from './permission-route';
import { SessionGuard } from './session.guard';

const COOKIE = { name: 'mipyme_session', secure: false, maxAgeSeconds: 43_200 };

interface FakeRequest {
  method: string;
  headers: Record<string, string | undefined>;
  identity?: AuthenticatedSession;
}

type Declaration = 'public' | RouteDeclaration | undefined;

class FakeSessionService {
  readonly resolved: string[] = [];
  private readonly sessions = new Map<string, AuthenticatedSession>([
    [
      'token-bueno',
      {
        sessionId: 'session-1',
        userId: 'user-1',
        businessId: 'business-1',
        role: 'owner',
      },
    ],
    [
      'token-cajero',
      {
        sessionId: 'session-2',
        userId: 'user-2',
        businessId: 'business-1',
        role: 'cashier',
      },
    ],
  ]);

  resolve(token: string): Promise<AuthenticatedSession | undefined> {
    this.resolved.push(token);
    return Promise.resolve(this.sessions.get(token));
  }
}

function context(request: FakeRequest, declaration: Declaration): ExecutionContext {
  const handler = (): void => undefined;
  const controller = class TestController {};
  if (declaration === 'public') {
    Reflect.defineMetadata(PUBLIC_ROUTE_KEY, true, handler);
  } else if (declaration !== undefined) {
    Reflect.defineMetadata(PERMISSION_ROUTE_KEY, declaration, handler);
  }

  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
    getClass: () => controller,
  } as unknown as ExecutionContext;
}

function buildGuard(): { guard: SessionGuard; sessions: FakeSessionService } {
  const sessions = new FakeSessionService();
  return {
    sessions,
    guard: new SessionGuard(new Reflector(), sessions as unknown as SessionService, COOKIE),
  };
}

async function rejection(activation: Promise<boolean>): Promise<HttpException> {
  try {
    await activation;
  } catch (error) {
    if (error instanceof HttpException) {
      return error;
    }
    throw error;
  }
  throw new Error('la guarda dejó pasar una petición que debía rechazar');
}

const ANY: RouteDeclaration = { kind: 'any-signed-in' };

describe('SessionGuard (S5, S12)', () => {
  it('lets a public route through without a session', async () => {
    const { guard, sessions } = buildGuard();

    await expect(guard.canActivate(context({ method: 'GET', headers: {} }, 'public'))).resolves.toBe(
      true,
    );
    expect(sessions.resolved).toEqual([]);
  });

  it('refuses a private route without the session cookie', async () => {
    const { guard } = buildGuard();

    const error = await rejection(guard.canActivate(context({ method: 'GET', headers: {} }, ANY)));

    expect(error.getStatus()).toBe(401);
  });

  it('refuses a private route whose token is not a live session', async () => {
    const { guard } = buildGuard();
    const request: FakeRequest = {
      method: 'GET',
      headers: { cookie: 'mipyme_session=token-vencido' },
    };

    const error = await rejection(guard.canActivate(context(request, ANY)));

    expect(error.getStatus()).toBe(401);
    expect(request.identity).toBeUndefined();
  });

  it('attaches the session identity and its database role', async () => {
    const { guard } = buildGuard();
    const request: FakeRequest = {
      method: 'GET',
      headers: { cookie: 'tema=oscuro; mipyme_session=token-bueno' },
    };

    await expect(guard.canActivate(context(request, ANY))).resolves.toBe(true);
    expect(request.identity).toEqual({
      sessionId: 'session-1',
      userId: 'user-1',
      businessId: 'business-1',
      role: 'owner',
    });
  });

  it('refuses a private route that declares nothing, even with a live session (closed by default)', async () => {
    const { guard } = buildGuard();
    const request: FakeRequest = {
      method: 'GET',
      headers: { cookie: 'mipyme_session=token-bueno' },
    };

    const error = await rejection(guard.canActivate(context(request, undefined)));

    expect(error.getStatus()).toBe(403);
    expect(error.message).toBe(IDENTITY_ERROR_MESSAGES.forbidden);
    expect(request.identity).toBeUndefined();
  });

  it('lets a declared permission through when the role carries it (S11)', async () => {
    const { guard } = buildGuard();
    const request: FakeRequest = {
      method: 'GET',
      headers: { cookie: 'mipyme_session=token-bueno' },
    };

    await expect(
      guard.canActivate(context(request, { kind: 'permission', permission: 'viewUserList' })),
    ).resolves.toBe(true);
  });

  it('answers 403 with the Spanish message when the role lacks the permission and changes nothing (S12)', async () => {
    const { guard } = buildGuard();
    const request: FakeRequest = {
      method: 'GET',
      headers: { cookie: 'mipyme_session=token-cajero' },
    };

    const error = await rejection(
      guard.canActivate(context(request, { kind: 'permission', permission: 'viewUserList' })),
    );

    expect(error.getStatus()).toBe(403);
    expect(error.message).toBe(IDENTITY_ERROR_MESSAGES.forbidden);
    expect(request.identity).toBeUndefined();
  });

  it('refuses a state-changing request from a foreign origin before looking at the session (S5)', async () => {
    const { guard, sessions } = buildGuard();
    const request: FakeRequest = {
      method: 'POST',
      headers: { origin: 'http://malo.example', host: 'app.local:8180' },
    };

    const error = await rejection(guard.canActivate(context(request, ANY)));

    expect(error.getStatus()).toBe(403);
    expect(error.message).toBe(IDENTITY_ERROR_MESSAGES.foreignOrigin);
    expect(sessions.resolved).toEqual([]);
  });

  it('refuses a foreign origin on a public state-changing route (setup, login)', async () => {
    const { guard } = buildGuard();
    const request: FakeRequest = {
      method: 'POST',
      headers: { origin: 'http://malo.example', host: 'app.local:8180' },
    };

    const error = await rejection(guard.canActivate(context(request, 'public')));

    expect(error.getStatus()).toBe(403);
  });

  it('does not look at the origin of a safe request', async () => {
    const { guard } = buildGuard();
    const request: FakeRequest = {
      method: 'GET',
      headers: { origin: 'http://malo.example', host: 'app.local:8180' },
    };

    await expect(guard.canActivate(context(request, 'public'))).resolves.toBe(true);
  });
});
