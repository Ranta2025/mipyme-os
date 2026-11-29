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
import { parseLoginRequest, parseSetupRequest } from './identity.dto';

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

  it('drops control characters and caps the username instead of rejecting it (S3, S7)', () => {
    // The answer stays the same 401 path for every username: it is not the body
    // that tells an attacker which one was wrong.
    expect(parseLoginRequest({ username: 'ana\u0000', password: 'x' }).username).toBe('ana');
    const long = parseLoginRequest({ username: 'z'.repeat(90_000), password: 'x' }).username;
    expect(long).toHaveLength(USERNAME_MAX_LENGTH);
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
