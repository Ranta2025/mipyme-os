import type { UserRole } from '@mipyme-os/contracts';

/**
 * Spanish copy of the identity screens that the contracts do not define.
 *
 * The wording that is part of the contract lives in
 * `IDENTITY_ERROR_MESSAGES` (`packages/contracts/src/identity.ts`) and is
 * imported, never retyped. These strings are the local complements: what the
 * panel says when the API does not answer, and the labels of the roles.
 */

/** The request never got an answer. Never shown as a wrong password (S8). */
export const UNREACHABLE_MESSAGE =
  'No se pudo conectar con el servidor. Revisa que la API esté encendida e inténtalo de nuevo.';

/** The API answered something the panel cannot use. */
export const UNEXPECTED_MESSAGE = 'No se pudo completar la solicitud. Inténtalo de nuevo.';

/**
 * Title of the boot notice of an unusable answer (S26): the request arrived, so
 * the panel never claims that the server is down and never blames the user.
 */
export const SESSION_UNEXPECTED_TITLE = 'El servidor respondió algo inesperado';

/**
 * A password change that got no readable answer (S32): the connection was lost,
 * the request timed out, or the body could not be read. The API may have
 * applied it, so the screen never calls it a plain failure.
 */
export const PASSWORD_CHANGE_UNKNOWN_MESSAGE =
  'No se pudo confirmar el cambio de contraseña: puede que ya se haya cambiado. Antes de intentarlo de nuevo, prueba iniciar sesión con la contraseña nueva.';

/**
 * Names the user a manager is resetting the password of, so the panel never
 * makes the manager guess whose password it is about to replace (S31).
 */
export function resetPasswordTargetMessage(fullName: string, username: string): string {
  return `Vas a restablecer la contraseña de ${fullName} (${username}). Al guardarla, todas sus sesiones se cierran y deberá entrar con la nueva.`;
}

/** Link to the offline help, which is reachable without a session (S26). */
export const OFFLINE_HELP_LINK_LABEL = 'Ver qué hacer sin conexión';

/** Platform default of the error envelope for HTTP 429 (see `identity.ts`). */
export const THROTTLED_MESSAGE = 'Demasiadas solicitudes. Inténtalo de nuevo más tarde.';

/** Logout needs the API: without it the session stays valid server-side. */
export const LOGOUT_FAILED_MESSAGE =
  'No se pudo cerrar la sesión. Revisa la conexión e inténtalo de nuevo.';

export const SESSION_LOADING_MESSAGE = 'Comprobando la sesión…';

export const SESSION_UNREACHABLE_TITLE = 'No hay conexión con el servidor';

export const SESSION_UNREACHABLE_BODY =
  'La API no responde, así que no se puede comprobar la sesión ni iniciar sesión. Revisa que el servicio esté encendido y vuelve a intentarlo.';

/** Role names the shell displays; every role of the contract has one. */
export const ROLE_LABELS: Readonly<Record<UserRole, string>> = {
  owner: 'Propietario',
  admin: 'Administrador',
  cashier: 'Cajero',
  warehouse: 'Almacenero',
};

/** Shown instead of a screen the signed-in role may not open (S17). */
export const NO_PERMISSION_TITLE = 'No tienes permiso';

export const NO_PERMISSION_BODY =
  'Tu rol no puede abrir esta pantalla. Si crees que es un error, pídele al propietario de la empresa que revise tu rol.';

/** User list states. */
export const USERS_LOADING_MESSAGE = 'Cargando usuarios…';

export const USERS_EMPTY_MESSAGE = 'Todavía no hay otros usuarios en esta empresa.';

/** Active state of one user row. */
export const USER_ACTIVE_LABEL = 'Activo';

export const USER_INACTIVE_LABEL = 'Inactivo';
