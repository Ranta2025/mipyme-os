/** Routes of the screens that exist without a session. */
export const IDENTITY_ROUTES = {
  /** `POST /setup`: business and owner, only while no business exists. */
  setup: '/configuracion-inicial',
  /** `POST /auth/login`. */
  login: '/iniciar-sesion',
  /**
   * Offline help (S26): it needs no session, because the visitor most likely to
   * read it is the one whose API is down at boot, with no session to resolve.
   */
  offline: '/sin-conexion',
} as const;

/** The shell home, where a signed-in user lands. */
export const HOME_ROUTE = '/';

/** First public screen a visitor without a session must see. */
export function anonymousLanding(setupRequired: boolean): string {
  return setupRequired ? IDENTITY_ROUTES.setup : IDENTITY_ROUTES.login;
}
