import type { Clock } from '../domain/ports/clock.port';

/** The real clock; the port exists so tests move time instead of sleeping. */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
