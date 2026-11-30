import type { JSX } from 'react';
import { Navigate, Outlet } from 'react-router';
import { useSession } from '../../../shared/session/session-provider';
import { anonymousLanding } from '../lib/routes';
import { SessionLoading, SessionUnexpected, SessionUnreachable } from './session-gates';

/**
 * Guard of every screen that needs a session (S5, S8). Without a session the
 * only reachable screens are the first-run setup and the login, so a protected
 * route sends the visitor to whichever of the two is current.
 */
export function RequireSession(): JSX.Element {
  const { status, setupRequired } = useSession();

  if (status === 'loading') {
    return <SessionLoading />;
  }
  if (status === 'unreachable') {
    return <SessionUnreachable />;
  }
  if (status === 'unexpected') {
    return <SessionUnexpected />;
  }
  if (status === 'anonymous') {
    return <Navigate to={anonymousLanding(setupRequired)} replace />;
  }
  return <Outlet />;
}
