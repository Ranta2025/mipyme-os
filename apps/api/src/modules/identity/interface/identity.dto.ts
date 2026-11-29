import { BadRequestException } from '@nestjs/common';
import type { LoginRequest, SetupRequest } from '@mipyme-os/contracts';
import { passwordValidationIssues } from '../domain/password';
import { normalizeUsername, usernameValidationIssues } from '../domain/username';

/**
 * Request bodies of the identity endpoints (S2, S3).
 *
 * The validation is plain TypeScript instead of `class-validator` so no
 * dependency is added for four fields; the messages are collected per field and
 * thrown as a `BadRequestException` with the message array the platform error
 * envelope already reports as `details`, which is what the screen renders next to
 * each field.
 *
 * Nothing here reads a business or a user identifier: the business and the user
 * of a session come from the session itself (S5).
 */
const BUSINESS_NAME_MAX_LENGTH = 120;
const OWNER_FULL_NAME_MAX_LENGTH = 120;

function field(body: unknown, name: string): string {
  if (typeof body !== 'object' || body === null) {
    return '';
  }
  const value = (body as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : '';
}

function reject(messages: readonly string[]): void {
  if (messages.length > 0) {
    throw new BadRequestException([...messages]);
  }
}

export function parseSetupRequest(body: unknown): SetupRequest {
  const businessName = field(body, 'businessName').trim();
  const ownerFullName = field(body, 'ownerFullName').trim();
  const username = field(body, 'username').trim();
  const password = field(body, 'password');

  const messages: string[] = [];
  if (businessName === '') {
    messages.push('El nombre de la empresa es obligatorio.');
  } else if (businessName.length > BUSINESS_NAME_MAX_LENGTH) {
    messages.push(
      `El nombre de la empresa no puede superar los ${BUSINESS_NAME_MAX_LENGTH} caracteres.`,
    );
  }
  if (ownerFullName === '') {
    messages.push('El nombre del dueño es obligatorio.');
  } else if (ownerFullName.length > OWNER_FULL_NAME_MAX_LENGTH) {
    messages.push(
      `El nombre del dueño no puede superar los ${OWNER_FULL_NAME_MAX_LENGTH} caracteres.`,
    );
  }
  messages.push(...usernameValidationIssues(username));
  messages.push(...passwordValidationIssues(password));
  reject(messages);

  return {
    businessName,
    ownerFullName,
    // Stored and compared in its canonical form; uniqueness ignores case (S3).
    username: normalizeUsername(username),
    password,
  };
}

export function parseLoginRequest(body: unknown): LoginRequest {
  const username = field(body, 'username').trim();
  const password = field(body, 'password');

  const messages: string[] = [];
  if (username === '') {
    messages.push('El usuario es obligatorio.');
  }
  if (password === '') {
    messages.push('La contraseña es obligatoria.');
  }
  reject(messages);

  // The password policy is not re-checked on login: an existing password that
  // no longer satisfies it must still be accepted, and the answer for a wrong
  // one is the same 401 as always (S3).
  return { username: normalizeUsername(username), password };
}
