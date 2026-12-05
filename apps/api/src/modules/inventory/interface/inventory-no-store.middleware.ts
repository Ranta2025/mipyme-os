import { Injectable } from '@nestjs/common';
import type { NestMiddleware } from '@nestjs/common';

/** The only value this middleware writes. */
export const NO_STORE = 'no-store';

/** Structural view of the response, so a test can pass a plain fake. */
export interface NoStoreResponseLike {
  setHeader(name: string, value: string): unknown;
}

/**
 * `Cache-Control: no-store` on every answer of the inventory (S7, S24).
 *
 * Declaring the header on the handler is not enough: Nest applies a handler's headers
 * only once the guards let the request through, so a `401` of a missing session or a
 * `403` of a role without `manageInventory` would come back without it and a shared
 * proxy could store a stock answer. A middleware runs before the guard, so the header is
 * there for the `200`, the `401`, the `403` and anything the error filter writes after a
 * rejection.
 *
 * The catalog has its own copy of this middleware for its own routes; it is eight lines
 * and importing it across modules would make one module's internals another's
 * dependency.
 */
@Injectable()
export class InventoryNoStoreMiddleware implements NestMiddleware {
  use(_request: unknown, response: NoStoreResponseLike, next: () => void): void {
    response.setHeader('Cache-Control', NO_STORE);
    next();
  }
}
