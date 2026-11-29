import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { LoginResponse, LogoutResponse, SessionResponse } from '@mipyme-os/contracts';
import type { LoginService } from '../application/login.service';
import { LOGIN_SERVICE } from '../application/login.service';
import type { LogoutService } from '../application/logout.service';
import { LOGOUT_SERVICE } from '../application/logout.service';
import type { SessionService } from '../application/session.service';
import { SESSION_SERVICE } from '../application/session.service';
import { UnauthenticatedError } from '../domain/identity-errors';
import {
  clientAddress,
  CLIENT_ADDRESS_POLICY,
  type ClientAddressPolicy,
} from './client-address';
import type { IdentityResponse } from './identity-response';
import { parseLoginRequest } from './identity.dto';
import { invalidCredentials, throttled, unauthenticated } from './identity-http-errors';
import { Public } from '../../../platform/http/public-route';
import type { IdentityRequest } from './session.guard';
import {
  clearSessionCookie,
  serializeSessionCookie,
  SESSION_COOKIE_SETTINGS,
  type SessionCookieSettings,
} from './session-cookie';

/**
 * Login, logout and the current session (S3, S4, S5).
 *
 * Login is public and answers 200 with the session body plus the cookie; logout
 * and the session read require a live session, which the global guard already
 * resolved into `request.identity`.
 */
@Controller('auth')
export class SessionController {
  constructor(
    @Inject(LOGIN_SERVICE) private readonly loginService: LoginService,
    @Inject(LOGOUT_SERVICE) private readonly logoutService: LogoutService,
    @Inject(SESSION_SERVICE) private readonly sessionService: SessionService,
    @Inject(SESSION_COOKIE_SETTINGS) private readonly cookie: SessionCookieSettings,
    @Inject(CLIENT_ADDRESS_POLICY) private readonly addresses: ClientAddressPolicy,
  ) {}

  @Post('login')
  @Public()
  @HttpCode(200)
  async login(
    @Body() body: unknown,
    @Req() request: IdentityRequest,
    @Res({ passthrough: true }) response: IdentityResponse,
  ): Promise<LoginResponse> {
    const input = parseLoginRequest(body);
    const result = await this.loginService.login({
      username: input.username,
      password: input.password,
      address: clientAddress(request, this.addresses),
    });

    if (result.kind === 'throttled') {
      throw throttled();
    }
    if (result.kind === 'invalid') {
      throw invalidCredentials();
    }

    response.setHeader('Set-Cookie', serializeSessionCookie(this.cookie, result.token));
    return result.session;
  }

  @Post('logout')
  @HttpCode(200)
  async logout(
    @Req() request: IdentityRequest,
    @Res({ passthrough: true }) response: IdentityResponse,
  ): Promise<LogoutResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    await this.logoutService.logout(identity);
    response.setHeader('Set-Cookie', clearSessionCookie(this.cookie));
    return { loggedOut: true };
  }

  @Get('session')
  async session(@Req() request: IdentityRequest): Promise<SessionResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    try {
      return await this.sessionService.current(identity);
    } catch (error) {
      // A session whose user was deactivated or removed is no session any more.
      if (error instanceof UnauthenticatedError) {
        throw unauthenticated();
      }
      throw error;
    }
  }
}
