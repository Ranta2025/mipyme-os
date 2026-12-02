import { describe, expect, it } from 'vitest';
import {
  BRANCH_ADDRESS_MAX_LENGTH,
  BRANCH_NAME_MAX_LENGTH,
  BRANCH_PHONE_MAX_LENGTH,
  MAIN_BRANCH_NAME,
  assertBranchCanBeDeactivated,
  branchAddressValidationIssues,
  branchNameValidationIssues,
  branchPhoneValidationIssues,
  normalizeBranchName,
  normalizeOptionalBranchText,
  toBranchSummary,
  type Branch,
} from './branch';
import { MainBranchUndeactivatableError } from './identity-errors';

/**
 * S35: the branch rules the API applies before it writes. The database enforces
 * the same bounds with check constraints and the two indexes (unique name per
 * business ignoring case, one main branch); here are the messages and the
 * normalizations both sides share, so a name that is accepted is stored exactly
 * as it was compared.
 */

function branch(overrides: Partial<Branch> = {}): Branch {
  return {
    id: 'branch-1',
    businessId: 'business-1',
    name: 'Centro',
    address: null,
    phone: null,
    isActive: true,
    isMain: false,
    ...overrides,
  };
}

describe('branch name (S35)', () => {
  it('names the branch setup creates for an existing install', () => {
    expect(MAIN_BRANCH_NAME).toBe('Principal');
  });

  it('trims the name before it is compared or stored', () => {
    expect(normalizeBranchName('  Centro  ')).toBe('Centro');
    expect(branchNameValidationIssues('  Centro  ')).toEqual([]);
  });

  it('requires a name', () => {
    expect(branchNameValidationIssues('   ')).toEqual(['El nombre de la sucursal es obligatorio.']);
  });

  it('accepts 1 to 80 characters after trimming', () => {
    expect(branchNameValidationIssues('a')).toEqual([]);
    expect(branchNameValidationIssues('a'.repeat(BRANCH_NAME_MAX_LENGTH))).toEqual([]);
    expect(branchNameValidationIssues(` ${'a'.repeat(BRANCH_NAME_MAX_LENGTH)} `)).toEqual([]);
    expect(branchNameValidationIssues('a'.repeat(BRANCH_NAME_MAX_LENGTH + 1))).toEqual([
      'El nombre de la sucursal no puede superar los 80 caracteres.',
    ]);
  });

  it('refuses control characters, which the database cannot store', () => {
    expect(branchNameValidationIssues('Centro\u0000')).toEqual([
      'El nombre de la sucursal contiene caracteres no válidos.',
    ]);
  });
});

describe('branch address (S35)', () => {
  it('is optional and becomes null when it is blank', () => {
    expect(normalizeOptionalBranchText('   ')).toBeNull();
    expect(normalizeOptionalBranchText(' Calle 1 #2 ')).toBe('Calle 1 #2');
    expect(branchAddressValidationIssues('   ')).toEqual([]);
  });

  it('accepts up to 200 characters', () => {
    expect(branchAddressValidationIssues('a'.repeat(BRANCH_ADDRESS_MAX_LENGTH))).toEqual([]);
    expect(branchAddressValidationIssues('a'.repeat(BRANCH_ADDRESS_MAX_LENGTH + 1))).toEqual([
      'La dirección no puede superar los 200 caracteres.',
    ]);
  });

  it('refuses control characters', () => {
    expect(branchAddressValidationIssues('Calle\n1')).toEqual([
      'La dirección contiene caracteres no válidos.',
    ]);
  });
});

describe('branch phone (S35)', () => {
  it('accepts digits, spaces and the signs + - ( )', () => {
    expect(branchPhoneValidationIssues('+53 7 123-4567')).toEqual([]);
    expect(branchPhoneValidationIssues('(041) 555 12 34')).toEqual([]);
    expect(branchPhoneValidationIssues('   ')).toEqual([]);
  });

  it('refuses any other character', () => {
    expect(branchPhoneValidationIssues('+53 7 123.4567')).toEqual([
      'El teléfono solo admite números, espacios y los signos +, -, ( y ).',
    ]);
    expect(branchPhoneValidationIssues('llamar a Ana')).toHaveLength(1);
  });

  it('accepts up to 30 characters', () => {
    expect(branchPhoneValidationIssues('1'.repeat(BRANCH_PHONE_MAX_LENGTH))).toEqual([]);
    expect(branchPhoneValidationIssues('1'.repeat(BRANCH_PHONE_MAX_LENGTH + 1))).toEqual([
      'El teléfono no puede superar los 30 caracteres.',
    ]);
  });
});

describe('the main branch (S35)', () => {
  it('cannot be deactivated, so the business always has an active branch', () => {
    expect(() => assertBranchCanBeDeactivated(branch({ isMain: true }))).toThrow(
      MainBranchUndeactivatableError,
    );
    expect(() => assertBranchCanBeDeactivated(branch({ isMain: false }))).not.toThrow();
    // Repeating a deactivation of any other branch is not an error (S21 pattern).
    expect(() =>
      assertBranchCanBeDeactivated(branch({ isMain: false, isActive: false })),
    ).not.toThrow();
  });
});

describe('the branch of the list (S35, S37)', () => {
  it('shows name, address, phone and both flags, never the business id', () => {
    expect(toBranchSummary(branch({ address: 'Calle 1', phone: '+53 7 123-4567' }))).toEqual({
      id: 'branch-1',
      name: 'Centro',
      address: 'Calle 1',
      phone: '+53 7 123-4567',
      isActive: true,
      isMain: false,
    });
    expect(toBranchSummary(branch())).not.toHaveProperty('businessId');
  });
});
