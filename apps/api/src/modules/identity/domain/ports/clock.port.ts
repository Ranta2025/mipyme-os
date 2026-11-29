/**
 * Time port. Session expiry, the idle refresh and the throttle window are rules
 * about instants, so they take the time from here and a test can move it instead
 * of sleeping.
 */
export const CLOCK = Symbol('Clock');

export interface Clock {
  now(): Date;
}
