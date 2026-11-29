import { Body, Controller, Get, Inject, Post, Res } from '@nestjs/common';
import type { SetupResponse, SetupStatusResponse } from '@mipyme-os/contracts';
import type { SetupService } from '../application/setup.service';
import { SETUP_SERVICE } from '../application/setup.service';
import { SetupAlreadyCompletedError, UsernameAlreadyTakenError } from '../domain/identity-errors';
import { parseSetupRequest } from './identity.dto';
import type { IdentityResponse } from './identity-response';
import { setupAlreadyCompleted } from './identity-http-errors';
import { Public } from '../../../platform/http/public-route';
import {
  serializeSessionCookie,
  SESSION_COOKIE_SETTINGS,
  type SessionCookieSettings,
} from './session-cookie';

/**
 * First run (S2): `GET /api/v1/setup/status` and `POST /api/v1/setup`, both public
 * and neither of them carrying a business id — the install has exactly one
 * business or none.
 *
 * A successful setup answers 201 with the session body and sets the cookie, so
 * the owner is signed in without a second round trip. The losing request of two
 * concurrent setups gets the 409 of the contract with the same message a later
 * setup gets.
 */
@Controller('setup')
export class SetupController {
  constructor(
    @Inject(SETUP_SERVICE) private readonly setupService: SetupService,
    @Inject(SESSION_COOKIE_SETTINGS) private readonly cookie: SessionCookieSettings,
  ) {}

  @Get('status')
  @Public()
  async status(): Promise<SetupStatusResponse> {
    return await this.setupService.status();
  }

  @Post()
  @Public()
  async setup(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: IdentityResponse,
  ): Promise<SetupResponse> {
    const request = parseSetupRequest(body);
    try {
      const started = await this.setupService.setup(request);
      response.setHeader('Set-Cookie', serializeSessionCookie(this.cookie, started.token));
      return started.session;
    } catch (error) {
      if (
        error instanceof SetupAlreadyCompletedError ||
        error instanceof UsernameAlreadyTakenError
      ) {
        throw setupAlreadyCompleted();
      }
      throw error;
    }
  }
}
