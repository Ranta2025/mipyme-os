import { IDENTITY_ERROR_MESSAGES } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { uuidBranchId } from './target-branch-id';

/**
 * A branch id arrives in the path, not in the body: it is validated and
 * normalized exactly like a user id, and a malformed one answers the 404 of a
 * branch that does not exist instead of reaching the database (S37).
 */
describe('uuidBranchId (S37)', () => {
  it('returns the canonical id and normalizes the letter case', () => {
    const id = '6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e11';

    expect(uuidBranchId(id)).toBe(id);
    expect(uuidBranchId(id.toUpperCase())).toBe(id);
    expect(uuidBranchId('6F2F0F74-4c1c-4a63-9C1D-2a4b8f0d7e11')).toBe(id);
  });

  it.each([
    ['abc'],
    [''],
    ['123'],
    ['6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e1'],
    ['6f2f0f744c1c4a639c1d2a4b8f0d7e11'],
    ['6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e11 or 1=1'],
  ])('answers 404 branchNotFound for %s instead of reaching the database', (value) => {
    expect(() => uuidBranchId(value)).toThrow(ApiErrorException);

    try {
      uuidBranchId(value);
    } catch (error) {
      expect(error).toBeInstanceOf(ApiErrorException);
      const failure = error as ApiErrorException;
      expect(failure.getStatus()).toBe(404);
      expect(failure.detail.message).toBe(IDENTITY_ERROR_MESSAGES.branchNotFound);
    }
  });
});
