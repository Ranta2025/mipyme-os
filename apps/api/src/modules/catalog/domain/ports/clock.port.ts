/**
 * Port of the clock (S8-S12).
 *
 * The audit row of a change carries the instant the change happened, and the unit
 * tests need that instant to be deterministic, so the use cases ask for it instead
 * of reading `new Date()`. The port lives in the domain, next to the other ports
 * of the block, and the adapter in `infrastructure/`.
 */
export const CLOCK = Symbol('Clock');

export interface Clock {
  now(): Date;
}
