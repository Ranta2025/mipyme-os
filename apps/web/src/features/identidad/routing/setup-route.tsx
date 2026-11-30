import type { JSX, ReactNode } from 'react';
import { Navigate } from 'react-router';
import { useSession } from '../../../shared/session/session-provider';
import { HOME_ROUTE, IDENTITY_ROUTES } from '../lib/routes';
import { SessionLoading, SessionUnexpected, SessionUnreachable } from './session-gates';

export interface SetupRouteProps {
  readonly children: ReactNode;
}

/**
 * The first-run screen is public but only while no business exists (S2): a
 * signed-in user goes home, and once a business exists the login takes over.
 */
export function SetupRoute({ children }: SetupRouteProps): JSX.Element {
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
  if (status === 'authenticated') {
    return <Navigate to={HOME_ROUTE} replace />;
  }
  return setupRequired ? <>{children}</> : <Navigate to={IDENTITY_ROUTES.login} replace />;
}
