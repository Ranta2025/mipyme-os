/**
 * The clock the inventory use cases read (S21).
 *
 * A document, its layers and its kardex rows share one instant: the one the posting
 * read from this port, so `occurred_at` is the same in the document, its layers, its
 * kardex rows and its outbox event, and the FIFO order of two receipts posted in one
 * millisecond is still the order they were posted in.
 *
 * The port is plain TypeScript — a `Date` in, a `Date` out — so the domain and the use
 * cases never depend on the system clock; the adapter in `infrastructure/` is the only
 * place that calls `new Date()`.
 */
export const CLOCK = Symbol('Clock');

export interface Clock {
  now(): Date;
}
