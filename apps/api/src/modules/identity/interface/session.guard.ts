import { Inject, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PUBLIC_ROUTE_KEY } from '../../../platform/http/public-route';
import type { AuthenticatedSession, SessionService } from '../application/session.service';
import { SESSION_SERVICE } from '../application/session.service';
import { hasPermission } from '../domain/permissions';
import { foreignOrigin, forbidden, unauthenticated } from './identity-http-errors';
import { isForeignOrigin } from './origin-check';
import { PERMISSION_ROUTE_KEY, type RouteDeclaration } from './permission-route';
import {
  readSessionCookie,
  SESSION_COOKIE_SETTINGS,
  type SessionCookieSettings,
} from './session-cookie';

/**
 * The single gate of the API (S5).
 *
 * Registered as the global guard, so every route requires a session unless it is
 * explicitly marked with `@Public()` — health, setup status, setup and login. A new
 * controller that forgets the marking is closed, not open, which is the only
 * failure direction that is safe by default.
 *
 * Order matters: the origin check runs first, before the session is even looked
 * at, so a cross-site request is refused without touching the database. Then a
 * public route gets through, and everything else needs a live session, whose
 * identity (session, user, business, role) is attached to the request for the
 * controller — never read from the body or the URL.
 *
 * The route declaration is checked after the session is resolved, because the
 * capability depends on the role the database just returned. A private route
 * that declares nothing is refused (closed by default), and a declared
 * permission the role does not carry answers 403 with the Spanish message (S12).
 */
export interface IdentityRequest {
  readonly method: string;
  readonly headers: Record<string, string | string[] | undefined>;
  identity?: AuthenticatedSession;
}

function header(value: string | string[] | undefined): string | undefined {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate === undefined || candidate.trim() === '' ? undefined : candidate;
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(SESSION_SERVICE) private readonly sessions: SessionService,
    @Inject(SESSION_COOKIE_SETTINGS) private readonly cookie: SessionCookieSettings,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<IdentityRequest>();

    if (
      isForeignOrigin({
        method: request.method,
        origin: header(request.headers['origin']),
        host: header(request.headers['host']),
      })
    ) {
      throw foreignOrigin();
    }

    const isPublic =
      this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true;
    if (isPublic) {
      return true;
    }

    const token = readSessionCookie(header(request.headers['cookie']), this.cookie.name);
    if (token === undefined) {
      throw unauthenticated();
    }

    const identity = await this.sessions.resolve(token);
    if (identity === undefined) {
      throw unauthenticated();
    }

    const declaration = this.reflector.getAllAndOverride<RouteDeclaration>(PERMISSION_ROUTE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (declaration === undefined) {
      // Closed by default: a private route must say what it needs (S12).
      throw forbidden();
    }
    if (declaration.kind === 'permission' && !hasPermission(identity.role, declaration.permission)) {
      throw forbidden();
    }

    request.identity = identity;
    return true;
  }
}
