import type { Branch } from '../../domain/branch';

/**
 * Driven port: the branches of the session's business (S35, S37).
 *
 * Every read is scoped by `businessId`, which comes from the session and never
 * from the request (S5): a branch of another business is indistinguishable from a
 * missing one and answers the same 404.
 *
 * `lockInBusiness` is the row lock of the edit and the state actions (S37,
 * decision 0007): the check and its change are one step, and two managers acting
 * on the same branch cannot deadlock because there is only one row to take. A
 * branch is never deleted: the state actions only flip `isActive`.
 *
 * `create` and `update` translate the unique violation of
 * `branch_business_name_lower_unique` into `BranchNameAlreadyTakenError`, so the
 * duplicate rule of S35 is decided by the database and stays true for two
 * parallel creations.
 */
export const BRANCH_REPOSITORY = Symbol('BranchRepository');

export interface NewBranch {
  readonly businessId: string;
  /** Already trimmed; uniqueness ignores case (S35). */
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
  readonly isMain: boolean;
}

export interface BranchEdit {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
}

export interface BranchActiveChange {
  readonly id: string;
  readonly businessId: string;
  readonly isActive: boolean;
}

export interface BranchRepository {
  /** The branches of the business, main first and then by name (S37). */
  list(businessId: string): Promise<readonly Branch[]>;
  /** @throws BranchNameAlreadyTakenError when the business already has that name. */
  create(input: NewBranch): Promise<Branch>;
  findInBusiness(id: string, businessId: string): Promise<Branch | undefined>;
  /**
   * Locks the row for the rest of the unit and returns it (S37). `undefined` when
   * the branch is not in this business: the caller answers 404.
   */
  lockInBusiness(id: string, businessId: string): Promise<Branch | undefined>;
  /** @throws BranchNameAlreadyTakenError when another branch holds that name. */
  update(input: BranchEdit): Promise<Branch | undefined>;
  setActive(input: BranchActiveChange): Promise<Branch | undefined>;
}
