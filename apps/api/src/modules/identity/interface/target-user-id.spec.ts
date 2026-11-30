import { IDENTITY_ERROR_MESSAGES } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { uuidTargetId } from './target-user-id';

/**
 * A target id arrives in the path, not in the body: it is only validated as a
 * user identifier, never as the business of the session (S12, S29).
 */
describe('uuidTargetId (S12, S29)', () => {
  it('returns the id unchanged when it is a uuid', () => {
    const id = '6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e11';

    expect(uuidTargetId(id)).toBe(id);
  });

  it('normalizes the letter case, so every spelling names the same uuid (S29)', () => {
    // PostgreSQL compares uuid values by value, not by text: the id the panel
    // sends in another case is the same user, and the owner protection and the
    // self-management refusal have to see the same row for both (S11, S29).
    const lower = '6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e11';

    expect(uuidTargetId(lower.toUpperCase())).toBe(lower);
    expect(uuidTargetId('6F2F0F74-4c1c-4a63-9C1D-2a4b8f0d7e11')).toBe(lower);
  });

  it.each([
    ['abc'],
    [''],
    ['123'],
    ['6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e1'],
    ['6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e114'],
    ['6f2f0f744c1c4a639c1d2a4b8f0d7e11'],
    ['6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e1g'],
    ['6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e11 or 1=1'],
  ])('answers 404 userNotFound for %s instead of reaching the database', (value) => {
    expect(() => uuidTargetId(value)).toThrow(ApiErrorException);

    try {
      uuidTargetId(value);
    } catch (error) {
      expect(error).toBeInstanceOf(ApiErrorException);
      const failure = error as ApiErrorException;
      expect(failure.getStatus()).toBe(404);
      expect(failure.detail.message).toBe(IDENTITY_ERROR_MESSAGES.userNotFound);
    }
  });
});
