/**
 * Client-side shape validation of the identity forms.
 *
 * Only what the panel can decide here: a field is empty. Password policy,
 * username uniqueness and the rest belong to the API, whose envelope message
 * and `details` are shown next to the form when it rejects a payload.
 */
export interface SetupValues {
  readonly businessName: string;
  readonly ownerFullName: string;
  readonly username: string;
  readonly password: string;
}

export interface LoginValues {
  readonly username: string;
  readonly password: string;
}

export type FieldErrors<T> = Partial<Record<keyof T, string>>;

export const SETUP_FIELD_MESSAGES = {
  businessName: 'Escribe el nombre de la empresa.',
  ownerFullName: 'Escribe el nombre completo del propietario.',
  username: 'Escribe un nombre de usuario.',
  password: 'Escribe una contraseña.',
} as const;

export const LOGIN_FIELD_MESSAGES = {
  username: 'Escribe tu nombre de usuario.',
  password: 'Escribe tu contraseña.',
} as const;

function isBlank(value: string): boolean {
  return value.trim() === '';
}

export function validateSetup(values: SetupValues): FieldErrors<SetupValues> {
  const errors: FieldErrors<SetupValues> = {};
  if (isBlank(values.businessName)) {
    errors.businessName = SETUP_FIELD_MESSAGES.businessName;
  }
  if (isBlank(values.ownerFullName)) {
    errors.ownerFullName = SETUP_FIELD_MESSAGES.ownerFullName;
  }
  if (isBlank(values.username)) {
    errors.username = SETUP_FIELD_MESSAGES.username;
  }
  if (isBlank(values.password)) {
    errors.password = SETUP_FIELD_MESSAGES.password;
  }
  return errors;
}

export function validateLogin(values: LoginValues): FieldErrors<LoginValues> {
  const errors: FieldErrors<LoginValues> = {};
  if (isBlank(values.username)) {
    errors.username = LOGIN_FIELD_MESSAGES.username;
  }
  if (isBlank(values.password)) {
    errors.password = LOGIN_FIELD_MESSAGES.password;
  }
  return errors;
}
