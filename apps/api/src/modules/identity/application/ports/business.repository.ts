import type { Business } from '../../domain/business';

/**
 * Driven port: the business of the install (S2, S9).
 *
 * `create` is where the concurrent setup race is decided: the unique constraint
 * of the install makes the loser fail with `SetupAlreadyCompletedError` instead
 * of creating a second business.
 */
export const BUSINESS_REPOSITORY = Symbol('BusinessRepository');

export interface NewBusiness {
  readonly name: string;
}

export interface BusinessRepository {
  count(): Promise<number>;
  findById(id: string): Promise<Business | undefined>;
  /** @throws SetupAlreadyCompletedError when the install already has a business. */
  create(input: NewBusiness): Promise<Business>;
}
