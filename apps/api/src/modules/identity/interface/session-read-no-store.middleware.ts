import { Injectable } from '@nestjs/common';
import type { NestMiddleware } from '@nestjs/common';

/** The only value this middleware writes. */
export const NO_STORE = 'no-store';

/** Structural view of the Express response, so the test can pass a plain fake. */
export interface NoStoreResponseLike {
  setHeader(name: string, value: string): unknown;
}

/**
 * `Cache-Control: no-store` on every answer of the session read (S25).
 *
 * Declaring the header on the handler with `@Header` is not enough: Nest applies
 * a handler's headers only once the guards let the request through, so the 401
 * of a missing, unknown or revoked cookie came back without it. A middleware runs
 * before the guard, so the header is there for the 200, for the 401 and for
 * anything the error filter writes after a rejection.
 */
@Injectable()
export class SessionReadNoStoreMiddleware implements NestMiddleware {
  use(_request: unknown, response: NoStoreResponseLike, next: () => void): void {
    response.setHeader('Cache-Control', NO_STORE);
    next();
  }
}
