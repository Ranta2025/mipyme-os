import type { JSX, ReactNode } from 'react';
import { Navigate } from 'react-router';
import { useSession } from '../../../shared/session/session-provider';
import { HOME_ROUTE, IDENTITY_ROUTES } from '../lib/routes';
import { SessionLoading, SessionUnexpected, SessionUnreachable } from './session-gates';

export interface LoginRouteProps {
  readonly children: ReactNode;
}

/**
 * The login is public (S5): a signed-in user goes home, and a fresh install
 * still without a business is sent to the first-run setup instead.
 */
export function LoginRoute({ children }: LoginRouteProps): JSX.Element {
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
  return setupRequired ? <Navigate to={IDENTITY_ROUTES.setup} replace /> : <>{children}</>;
}
