import {
  IDENTITY_VALIDATION_FIELD_BY_MESSAGE,
  IDENTITY_VALIDATION_MESSAGES,
  type ApiErrorEnvelope,
  type FieldError,
} from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../domain/password';
import { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH } from '../domain/username';
import {
  parseChangeOwnPasswordRequest,
  parseCreateBranchRequest,
  parseCreateUserRequest,
  parseLoginRequest,
  parseResetUserPasswordRequest,
  parseSetupRequest,
  parseUpdateBranchRequest,
  parseUpdateUserRequest,
} from './identity.dto';

interface Rejected {
  readonly details: readonly string[];
  readonly fieldErrors: readonly FieldError[];
}

function rejected(run: () => unknown): Rejected {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiErrorException) {
      return { details: error.errorDetails ?? [], fieldErrors: error.fieldErrors ?? [] };
    }
    throw error;
  }
  throw new Error('el validador aceptó un cuerpo inválido');
}

function details(run: () => unknown): readonly string[] {
  return rejected(run).details;
}

const VALID_SETUP = {
  businessName: ' Bodega La Esquina ',
  ownerFullName: ' Ana Pérez ',
  username: ' ana ',
  password: 'frase segura 123',
};

describe('setup body (S2)', () => {
  it('accepts a valid body and trims the names', () => {
    expect(parseSetupRequest(VALID_SETUP)).toEqual({
      businessName: 'Bodega La Esquina',
      ownerFullName: 'Ana Pérez',
      username: 'ana',
      password: 'frase segura 123',
    });
  });

  it('answers one message per invalid field, so the screen can show them next to the field', () => {
    const { details: messages, fieldErrors } = rejected(() =>
      parseSetupRequest({
        businessName: '  ',
        ownerFullName: '',
        username: 'a',
        password: 'corta',
      }),
    );

    expect(messages).toEqual([
      IDENTITY_VALIDATION_MESSAGES.businessNameRequired,
      IDENTITY_VALIDATION_MESSAGES.ownerFullNameRequired,
      IDENTITY_VALIDATION_MESSAGES.usernameLength,
      IDENTITY_VALIDATION_MESSAGES.passwordMinLength,
    ]);
    // Same messages, each paired with its input: `details` stays the flat list
    // older clients read, `fieldErrors` is what places them on the form.
    expect(fieldErrors).toEqual([
      { field: 'businessName', message: IDENTITY_VALIDATION_MESSAGES.businessNameRequired },
      { field: 'ownerFullName', message: IDENTITY_VALIDATION_MESSAGES.ownerFullNameRequired },
      { field: 'username', message: IDENTITY_VALIDATION_MESSAGES.usernameLength },
      { field: 'password', message: IDENTITY_VALIDATION_MESSAGES.passwordMinLength },
    ]);
  });

  it('caps the names of the business and the owner', () => {
    const messages = details(() =>
      parseSetupRequest({
        ...VALID_SETUP,
        businessName: 'a'.repeat(121),
        ownerFullName: 'b'.repeat(121),
      }),
    );

    expect(messages).toEqual([
      IDENTITY_VALIDATION_MESSAGES.businessNameTooLong,
      IDENTITY_VALIDATION_MESSAGES.ownerFullNameTooLong,
    ]);
  });

  it('refuses a body that is not an object', () => {
    expect(details(() => parseSetupRequest(undefined))).toHaveLength(4);
    expect(details(() => parseSetupRequest('texto'))).toHaveLength(4);
  });

  it('rejects a NUL byte instead of letting the database fail on it (S6)', () => {
    const { details: messages, fieldErrors } = rejected(() =>
      parseSetupRequest({ ...VALID_SETUP, ownerFullName: 'Ana\u0000' }),
    );

    expect(messages).toEqual([IDENTITY_VALIDATION_MESSAGES.ownerFullNameInvalid]);
    expect(fieldErrors).toEqual([
      { field: 'ownerFullName', message: IDENTITY_VALIDATION_MESSAGES.ownerFullNameInvalid },
    ]);
    expect(details(() => parseSetupRequest({ ...VALID_SETUP, businessName: 'A\u0000B' }))).toEqual([
      IDENTITY_VALIDATION_MESSAGES.businessNameInvalid,
    ]);
    expect(details(() => parseSetupRequest({ ...VALID_SETUP, username: 'ana\u0000' }))).toEqual([
      IDENTITY_VALIDATION_MESSAGES.usernameInvalid,
    ]);
  });
});

describe('login body (S3)', () => {
  it('accepts a username and a password', () => {
    expect(parseLoginRequest({ username: ' Ana ', password: 'frase segura 123' })).toEqual({
      username: 'ana',
      password: 'frase segura 123',
    });
  });

  it('requires both fields but never the setup password rules', () => {
    const { details: messages, fieldErrors } = rejected(() =>
      parseLoginRequest({ username: '', password: '' }),
    );

    expect(messages).toEqual([
      IDENTITY_VALIDATION_MESSAGES.usernameRequired,
      IDENTITY_VALIDATION_MESSAGES.passwordRequired,
    ]);
    expect(fieldErrors).toEqual([
      { field: 'username', message: IDENTITY_VALIDATION_MESSAGES.usernameRequired },
      { field: 'password', message: IDENTITY_VALIDATION_MESSAGES.passwordRequired },
    ]);
    expect(parseLoginRequest({ username: 'ana', password: 'x' })).toEqual({
      username: 'ana',
      password: 'x',
    });
  });

  it('refuses a body that is not an object', () => {
    expect(details(() => parseLoginRequest(null))).toHaveLength(2);
  });

  it('rejects a username past the limit or with control characters instead of truncating it (S25)', () => {
    // Login used to drop the control characters and cut the value at the limit,
    // so an overlong name silently became a valid one and a NUL was rewritten.
    // The rule is now the same one setup and user creation apply, and the message
    // stays next to the username input.
    const overlong = rejected(() =>
      parseLoginRequest({ username: 'z'.repeat(USERNAME_MAX_LENGTH + 1), password: 'x' }),
    );
    expect(overlong.details).toEqual([IDENTITY_VALIDATION_MESSAGES.usernameLength]);
    expect(overlong.fieldErrors).toEqual([
      { field: 'username', message: IDENTITY_VALIDATION_MESSAGES.usernameLength },
    ]);

    expect(
      details(() => parseLoginRequest({ username: 'z'.repeat(90_000), password: 'x' })),
    ).toEqual([IDENTITY_VALIDATION_MESSAGES.usernameLength]);
    expect(details(() => parseLoginRequest({ username: 'ana\u0000', password: 'x' }))).toEqual([
      IDENTITY_VALIDATION_MESSAGES.usernameInvalid,
    ]);

    // A username of exactly the limit is one somebody can have: it is accepted.
    expect(
      parseLoginRequest({ username: 'z'.repeat(USERNAME_MAX_LENGTH), password: 'x' }).username,
    ).toHaveLength(USERNAME_MAX_LENGTH);
    expect(parseLoginRequest({ username: ' Ana ', password: 'x' }).username).toBe('ana');
  });
});

describe('validation messages of the contract (S2, S3)', () => {
  it('maps every message the validators can produce to its field', () => {
    const produced = new Set<string>([
      ...details(() =>
        parseSetupRequest({
          businessName: 'a'.repeat(121),
          ownerFullName: 'b\u0000',
          username: 'a',
          password: '',
        }),
      ),
      ...details(() =>
        parseSetupRequest({ businessName: '', ownerFullName: '', username: '', password: 'corta' }),
      ),
      ...details(() => parseSetupRequest({ ...VALID_SETUP, username: 'a'.repeat(41) })),
      ...details(() => parseSetupRequest({ ...VALID_SETUP, password: 'a'.repeat(201) })),
      ...details(() => parseLoginRequest({ username: '', password: '' })),
    ]);

    for (const message of produced) {
      expect(IDENTITY_VALIDATION_FIELD_BY_MESSAGE[message]).toBeTypeOf('string');
    }
    expect(IDENTITY_VALIDATION_FIELD_BY_MESSAGE[IDENTITY_VALIDATION_MESSAGES.passwordMinLength]).toBe(
      'password',
    );
  });

  it('keeps the numbers of the messages in step with the domain rules', () => {
    expect(IDENTITY_VALIDATION_MESSAGES.usernameLength).toContain(String(USERNAME_MIN_LENGTH));
    expect(IDENTITY_VALIDATION_MESSAGES.usernameLength).toContain(String(USERNAME_MAX_LENGTH));
    expect(IDENTITY_VALIDATION_MESSAGES.passwordMinLength).toContain(String(PASSWORD_MIN_LENGTH));
    expect(IDENTITY_VALIDATION_MESSAGES.passwordTooLong).toContain(String(PASSWORD_MAX_LENGTH));
  });

  it('uses a code and a message the envelope already defined', () => {
    const envelope: ApiErrorEnvelope = {
      error: {
        code: 'VALIDATION_ERROR',
        message: IDENTITY_VALIDATION_MESSAGES.businessNameRequired,
        requestId: 'x',
        details: [],
        fieldErrors: [],
      },
    };
    expect(envelope.error.fieldErrors).toEqual([]);
  });
});

describe('user management bodies (S10, S11, S15, S21)', () => {
  it('accepts a create body, normalizing the username and keeping the password as typed', () => {
    expect(
      parseCreateUserRequest({
        fullName: ' Carla Nueva ',
        username: ' CARLA ',
        role: 'cashier',
        password: ' frase segura 123 ',
      }),
    ).toEqual({
      fullName: 'Carla Nueva',
      username: 'carla',
      role: 'cashier',
      password: ' frase segura 123 ',
    });
  });

  it('rejects the owner role on create and an unknown role on both bodies (S11)', () => {
    const created = rejected(() =>
      parseCreateUserRequest({
        fullName: 'Otra',
        username: 'otra',
        role: 'owner',
        password: 'frase segura 123',
      }),
    );
    expect(created.details).toEqual([IDENTITY_VALIDATION_MESSAGES.roleNotAssignable]);
    expect(created.fieldErrors).toEqual([
      { field: 'role', message: IDENTITY_VALIDATION_MESSAGES.roleNotAssignable },
    ]);

    for (const role of ['root', '']) {
      const expected =
        role === ''
          ? IDENTITY_VALIDATION_MESSAGES.roleRequired
          : IDENTITY_VALIDATION_MESSAGES.roleInvalid;
      expect(
        details(() =>
          parseUpdateUserRequest({ fullName: 'Otra', role }),
        ),
      ).toEqual([expected]);
    }
  });

  it('accepts the owner role in an edit body, because the owner sends its unchanged row', () => {
    expect(parseUpdateUserRequest({ fullName: 'Ana', role: 'owner' })).toEqual({
      fullName: 'Ana',
      role: 'owner',
    });
  });

  it('validates the full name, the username and the initial password of a create', () => {
    expect(
      details(() =>
        parseCreateUserRequest({ fullName: '', username: 'a', role: 'cashier', password: 'corta' }),
      ),
    ).toEqual([
      IDENTITY_VALIDATION_MESSAGES.fullNameRequired,
      IDENTITY_VALIDATION_MESSAGES.usernameLength,
      IDENTITY_VALIDATION_MESSAGES.passwordMinLength,
    ]);
    expect(
      details(() =>
        parseCreateUserRequest({
          fullName: 'a'.repeat(121),
          username: 'ana',
          role: 'cashier',
          password: 'frase segura 123',
        }),
      ),
    ).toEqual([IDENTITY_VALIDATION_MESSAGES.fullNameTooLong]);
    expect(
      details(() =>
        parseCreateUserRequest({
          fullName: 'Ana\u0000',
          username: 'ana',
          role: 'cashier',
          password: 'frase segura 123',
        }),
      ),
    ).toEqual([IDENTITY_VALIDATION_MESSAGES.fullNameInvalid]);
  });

  it('validates a manager password reset with the same policy as setup (S15)', () => {
    expect(parseResetUserPasswordRequest({ password: 'frase segura 123' })).toEqual({
      password: 'frase segura 123',
    });
    expect(details(() => parseResetUserPasswordRequest({ password: 'corta' }))).toEqual([
      IDENTITY_VALIDATION_MESSAGES.passwordMinLength,
    ]);
  });

  it('requires the current password and a valid new one for the own change (S14)', () => {
    expect(
      parseChangeOwnPasswordRequest({
        currentPassword: 'vieja',
        newPassword: 'frase nueva 456',
      }),
    ).toEqual({ currentPassword: 'vieja', newPassword: 'frase nueva 456' });

    const empty = rejected(() =>
      parseChangeOwnPasswordRequest({ currentPassword: '', newPassword: '' }),
    );
    expect(empty.details).toEqual([
      IDENTITY_VALIDATION_MESSAGES.currentPasswordRequired,
      IDENTITY_VALIDATION_MESSAGES.newPasswordRequired,
    ]);
    expect(empty.fieldErrors).toEqual([
      { field: 'currentPassword', message: IDENTITY_VALIDATION_MESSAGES.currentPasswordRequired },
      { field: 'newPassword', message: IDENTITY_VALIDATION_MESSAGES.newPasswordRequired },
    ]);
    expect(
      details(() =>
        parseChangeOwnPasswordRequest({ currentPassword: 'x', newPassword: 'a'.repeat(201) }),
      ),
    ).toEqual([IDENTITY_VALIDATION_MESSAGES.newPasswordTooLong]);
  });

  it('validates the new password with the shared rule, with its own message next to the field (S30)', () => {
    // The same boundary as creation and manager reset: the rule lives in
    // `domain/password.ts`, and only the wording of the field changes.
    expect(
      details(() =>
        parseChangeOwnPasswordRequest({
          currentPassword: 'x',
          newPassword: 'a'.repeat(PASSWORD_MIN_LENGTH - 1),
        }),
      ),
    ).toEqual([IDENTITY_VALIDATION_MESSAGES.newPasswordMinLength]);
    expect(
      parseChangeOwnPasswordRequest({
        currentPassword: 'x',
        newPassword: 'a'.repeat(PASSWORD_MIN_LENGTH),
      }).newPassword,
    ).toHaveLength(PASSWORD_MIN_LENGTH);
    expect(
      details(() =>
        parseChangeOwnPasswordRequest({
          currentPassword: 'x',
          newPassword: 'a'.repeat(PASSWORD_MAX_LENGTH + 1),
        }),
      ),
    ).toEqual([IDENTITY_VALIDATION_MESSAGES.newPasswordTooLong]);
  });
});

describe('branch body (S35, S37)', () => {
  it('trims the name and stores a blank address and phone as null', () => {
    expect(
      parseCreateBranchRequest({ name: ' Centro ', address: '   ', phone: ' +54 11 5555-1234 ' }),
    ).toEqual({ name: 'Centro', address: null, phone: '+54 11 5555-1234' });
    expect(parseUpdateBranchRequest({ name: 'Centro', address: null, phone: null })).toEqual({
      name: 'Centro',
      address: null,
      phone: null,
    });
  });

  it('answers field errors for the name, the address and the phone', () => {
    const { details: messages, fieldErrors } = rejected(() =>
      parseCreateBranchRequest({
        name: '   ',
        address: 'a'.repeat(201),
        phone: 'llamar',
      }),
    );

    expect(messages).toEqual([
      IDENTITY_VALIDATION_MESSAGES.branchNameRequired,
      IDENTITY_VALIDATION_MESSAGES.branchAddressTooLong,
      IDENTITY_VALIDATION_MESSAGES.branchPhoneInvalid,
    ]);
    expect(fieldErrors).toEqual([
      { field: 'name', message: IDENTITY_VALIDATION_MESSAGES.branchNameRequired },
      { field: 'address', message: IDENTITY_VALIDATION_MESSAGES.branchAddressTooLong },
      { field: 'phone', message: IDENTITY_VALIDATION_MESSAGES.branchPhoneInvalid },
    ]);
  });
});
