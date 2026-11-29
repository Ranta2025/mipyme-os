import { useState, type JSX } from 'react';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import { LOGOUT_FAILED_MESSAGE, ROLE_LABELS } from '../lib/copy';

/**
 * Signed-in user of the always-visible header, with the logout action. The
 * session lives server-side, so a failed logout keeps the user inside the
 * panel and says why: clearing it locally would leave a valid cookie behind.
 */
export function SessionMenu(): JSX.Element | null {
  const { session, logout } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (session === null) {
    return null;
  }

  const handleLogout = (): void => {
    setError(null);
    setPending(true);
    void logout().then((result) => {
      if (result.ok) {
        return;
      }
      setPending(false);
      setError(LOGOUT_FAILED_MESSAGE);
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="text-right">
        <p className="text-sm font-medium leading-tight">{session.user.fullName}</p>
        <p className="text-xs leading-tight text-muted-foreground">
          {ROLE_LABELS[session.user.role]}
        </p>
      </div>
      <Button variant="outline" size="sm" disabled={pending} onClick={handleLogout}>
        Cerrar sesión
      </Button>
      {error === null ? null : (
        <p role="alert" className="basis-full text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
