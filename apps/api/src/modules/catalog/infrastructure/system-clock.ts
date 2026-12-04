import type { Clock } from '../domain/ports/clock.port';

/**
 * The clock of the catalog (S12): the instant an audit row carries.
 *
 * A one-line adapter, next to the others of the block, so the use cases never
 * read `new Date()` and a test can ask for a fixed instant.
 */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
