import type { ApiErrorEnvelope, FieldError } from '@mipyme-os/contracts';

/**
 * Stable error envelope.
 *
 * The contract the client switches on is `code`: it never changes for a given
 * situation, and the Spanish `message` is safe to show to the user. Anything
 * that helps debugging (the thrown message, the validator output) goes in
 * `details`, never a stack trace and never the internals of a dependency.
 */

export interface ErrorDetail {
  readonly code: string;
  readonly message: string;
}

const UNEXPECTED: ErrorDetail = {
  code: 'INTERNAL_ERROR',
  message: 'Ocurrió un error inesperado. Inténtalo de nuevo más tarde.',
};

const FALLBACK: ErrorDetail = {
  code: 'HTTP_ERROR',
  message: 'La solicitud no se pudo completar.',
};

/** Rejected payload: the details are the messages produced by the validator. */
export const VALIDATION_ERROR: ErrorDetail = {
  code: 'VALIDATION_ERROR',
  message: 'La solicitud tiene datos inválidos.',
};

const BY_STATUS: Readonly<Record<number, ErrorDetail>> = {
  400: { code: 'BAD_REQUEST', message: 'La solicitud tiene datos inválidos.' },
  401: { code: 'UNAUTHORIZED', message: 'Necesitas iniciar sesión para continuar.' },
  403: { code: 'FORBIDDEN', message: 'No tienes permiso para realizar esta acción.' },
  404: { code: 'NOT_FOUND', message: 'El recurso solicitado no existe.' },
  409: { code: 'CONFLICT', message: 'La operación entra en conflicto con el estado actual.' },
  422: { code: 'UNPROCESSABLE_ENTITY', message: 'Los datos enviados no se pueden procesar.' },
  429: { code: 'TOO_MANY_REQUESTS', message: 'Demasiadas solicitudes. Inténtalo de nuevo más tarde.' },
};

export function internalError(): ErrorDetail {
  return UNEXPECTED;
}

/** Spanish message and stable code for an HTTP status. */
export function describeStatus(status: number): ErrorDetail {
  if (status >= 500) {
    return UNEXPECTED;
  }
  return BY_STATUS[status] ?? { code: `HTTP_${status}`, message: FALLBACK.message };
}

export interface EnvelopeInput {
  readonly code: string;
  readonly message: string;
  readonly requestId: string;
  readonly details?: readonly string[];
  readonly fieldErrors?: readonly FieldError[];
}

export function buildErrorEnvelope(input: EnvelopeInput): ApiErrorEnvelope {
  const details = input.details !== undefined && input.details.length > 0 ? input.details : undefined;
  const fieldErrors =
    input.fieldErrors !== undefined && input.fieldErrors.length > 0 ? input.fieldErrors : undefined;
  return {
    error: {
      code: input.code,
      message: input.message,
      requestId: input.requestId,
      ...(details !== undefined ? { details } : {}),
      ...(fieldErrors !== undefined ? { fieldErrors } : {}),
    },
  };
}
