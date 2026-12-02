import { IDENTITY_VALIDATION_MESSAGES, type BranchSummary } from '@mipyme-os/contracts';
import { MainBranchUndeactivatableError } from './identity-errors';

/**
 * Branches of the business (S35).
 *
 * A branch is never deleted: it is deactivated and can be reactivated, and the
 * main branch cannot be deactivated at all, so the business always has one active
 * branch. The database enforces the same rules with check constraints and two
 * indexes (unique name per business ignoring case, one main branch per business);
 * the bounds and the normalizations live here once, so the API refuses a value
 * with a Spanish message instead of letting PostgreSQL reject it with a 500.
 *
 * The trimming is the part both sides share: the name is compared and stored
 * trimmed, which is what makes " Centro" and "Centro" one name, and a blank
 * address or phone is stored as `null` instead of an empty string.
 */
export const BRANCH_NAME_MAX_LENGTH = 80;
export const BRANCH_ADDRESS_MAX_LENGTH = 200;
export const BRANCH_PHONE_MAX_LENGTH = 30;

/**
 * Name of the branch setup creates in the same transaction as the business and
 * the owner, and of the branch the migration adds to an install that already has
 * a business (S36). The main branch can be renamed afterwards.
 */
export const MAIN_BRANCH_NAME = 'Principal';

/** Digits, spaces and the four signs a phone number is written with (S35). */
const PHONE_PATTERN = /^[0-9 +()-]+$/u;

/**
 * Control characters, NUL first: PostgreSQL's `text` cannot store `\u0000` and
 * the driver rejects the whole statement, which would turn a malformed name into
 * a 500. Same rule as the identity bodies.
 */
const CONTROL_CHARACTERS = /\p{Cc}/u;

export interface Branch {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
  /** Trimmed when present; `null` when the branch has no address. */
  readonly address: string | null;
  /** Trimmed when present; `null` when the branch has no phone. */
  readonly phone: string | null;
  readonly isActive: boolean;
  readonly isMain: boolean;
}

/** The canonical form of a branch name: uniqueness and storage both use it. */
export function normalizeBranchName(name: string): string {
  return name.trim();
}

/** Optional text: trimmed, and `null` when nothing is left. */
export function normalizeOptionalBranchText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Spanish messages for a rejected name; empty when it is valid. */
export function branchNameValidationIssues(name: string): readonly string[] {
  const value = normalizeBranchName(name);
  if (value === '') {
    return [IDENTITY_VALIDATION_MESSAGES.branchNameRequired];
  }
  if (value.length > BRANCH_NAME_MAX_LENGTH) {
    return [IDENTITY_VALIDATION_MESSAGES.branchNameTooLong];
  }
  if (CONTROL_CHARACTERS.test(value)) {
    return [IDENTITY_VALIDATION_MESSAGES.branchNameInvalid];
  }
  return [];
}

/** Spanish messages for a rejected address; the address is optional (S35). */
export function branchAddressValidationIssues(address: string): readonly string[] {
  const value = normalizeBranchName(address);
  if (value === '') {
    return [];
  }
  if (value.length > BRANCH_ADDRESS_MAX_LENGTH) {
    return [IDENTITY_VALIDATION_MESSAGES.branchAddressTooLong];
  }
  if (CONTROL_CHARACTERS.test(value)) {
    return [IDENTITY_VALIDATION_MESSAGES.branchAddressInvalid];
  }
  return [];
}

/** Spanish messages for a rejected phone; the phone is optional (S35). */
export function branchPhoneValidationIssues(phone: string): readonly string[] {
  const value = normalizeBranchName(phone);
  if (value === '') {
    return [];
  }
  if (value.length > BRANCH_PHONE_MAX_LENGTH) {
    return [IDENTITY_VALIDATION_MESSAGES.branchPhoneTooLong];
  }
  if (!PHONE_PATTERN.test(value)) {
    return [IDENTITY_VALIDATION_MESSAGES.branchPhoneInvalid];
  }
  return [];
}

/**
 * Refuses a deactivation of the main branch (S35).
 *
 * The database says the same with `branch_main_active_check`, so this cannot be
 * skipped by a code path that forgets it; here it is what turns the refusal into
 * the 409 and the Spanish message of the contract instead of a failed statement.
 */
export function assertBranchCanBeDeactivated(branch: Branch): void {
  if (branch.isMain) {
    throw new MainBranchUndeactivatableError();
  }
}

/** One row of the branch list (S37): no business id, because the session has it (S5). */
export function toBranchSummary(branch: Branch): BranchSummary {
  return {
    id: branch.id,
    name: branch.name,
    address: branch.address,
    phone: branch.phone,
    isActive: branch.isActive,
    isMain: branch.isMain,
  };
}
