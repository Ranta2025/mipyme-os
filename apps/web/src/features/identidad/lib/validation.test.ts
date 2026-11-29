import { describe, expect, it } from 'vitest';
import {
  LOGIN_FIELD_MESSAGES,
  SETUP_FIELD_MESSAGES,
  validateLogin,
  validateSetup,
} from './validation';

describe('identity form validation', () => {
  it('requires every setup field and reports the message of each one', () => {
    expect(
      validateSetup({ businessName: '  ', ownerFullName: '', username: '', password: '  ' }),
    ).toEqual(SETUP_FIELD_MESSAGES);
  });

  it('accepts a complete setup form', () => {
    expect(
      validateSetup({
        businessName: 'Bodega La Esquina',
        ownerFullName: 'Ana Pérez',
        username: 'ana',
        password: 'secreta',
      }),
    ).toEqual({});
  });

  it('requires both login fields and reports the message of each one', () => {
    expect(validateLogin({ username: ' ', password: '' })).toEqual(LOGIN_FIELD_MESSAGES);
  });

  it('accepts a complete login form', () => {
    expect(validateLogin({ username: 'ana', password: 'secreta' })).toEqual({});
  });
});
