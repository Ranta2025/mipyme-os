/**
 * The business of the install. One business per install: the database enforces
 * that with a unique constraint, so two concurrent setups cannot both create one
 * (S2). Every other row of the install hangs from it (S9).
 */
export interface Business {
  readonly id: string;
  readonly name: string;
}
