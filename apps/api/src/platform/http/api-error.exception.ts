import { HttpException } from '@nestjs/common';
import type { FieldError } from '@mipyme-os/contracts';
import type { ErrorDetail } from './error-envelope';

/**
 * An HTTP error that carries its own code and message (S3, S5).
 *
 * Without it the envelope would answer the platform default for the status and
 * leave the real message in `details`, which breaks the contract: a 401 for a
 * wrong password must say "Usuario o contraseña incorrectos." in `message`, and a
 * 409 for a second setup must say the setup is already done. The code and the
 * message come from `@mipyme-os/contracts`, so the client and the API cannot
 * drift.
 *
 * A rejected body adds `fieldErrors` next to the same messages in `details`, so
 * the screen can place each one beside its input without parsing text.
 */
export class ApiErrorException extends HttpException {
  constructor(
    status: number,
    readonly detail: ErrorDetail,
    readonly errorDetails?: readonly string[],
    readonly fieldErrors?: readonly FieldError[],
  ) {
    super(detail.message, status);
  }
}
