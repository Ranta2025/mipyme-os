import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { parseLoginRequest, parseSetupRequest } from './identity.dto';

function details(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof BadRequestException) {
      const payload = error.getResponse() as { message?: string[] };
      return payload.message ?? [];
    }
    throw error;
  }
  throw new Error('el validador aceptó un cuerpo inválido');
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
    const messages = details(() =>
      parseSetupRequest({
        businessName: '  ',
        ownerFullName: '',
        username: 'a',
        password: 'corta',
      }),
    );

    expect(messages).toEqual([
      'El nombre de la empresa es obligatorio.',
      'El nombre del dueño es obligatorio.',
      'El usuario debe tener entre 3 y 40 caracteres.',
      'La contraseña debe tener al menos 8 caracteres.',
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
      'El nombre de la empresa no puede superar los 120 caracteres.',
      'El nombre del dueño no puede superar los 120 caracteres.',
    ]);
  });

  it('refuses a body that is not an object', () => {
    expect(details(() => parseSetupRequest(undefined))).toHaveLength(4);
    expect(details(() => parseSetupRequest('texto'))).toHaveLength(4);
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
    expect(details(() => parseLoginRequest({ username: '', password: '' }))).toEqual([
      'El usuario es obligatorio.',
      'La contraseña es obligatoria.',
    ]);
    expect(parseLoginRequest({ username: 'ana', password: 'x' })).toEqual({
      username: 'ana',
      password: 'x',
    });
  });

  it('refuses a body that is not an object', () => {
    expect(details(() => parseLoginRequest(null))).toHaveLength(2);
  });
});
