import type { BackupStatusResponse } from '@mipyme-os/contracts';
import { useEffect, useState, type JSX } from 'react';
import { Link } from 'react-router';
import { createBackupClient, type BackupClient } from '../../../shared/api/identity-client';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import { formatBackupInstant, formatBackupSize } from '../lib/backups';
import {
  BACKUPS_LAST_ATTEMPT_LABEL,
  BACKUPS_LAST_SUCCESS_LABEL,
  BACKUPS_LOADING_MESSAGE,
  BACKUPS_NEVER_LAST_SUCCESS,
  BACKUPS_RESTORE_NOTE,
  BACKUPS_RESTORE_TITLE,
  BACKUPS_SIZE_LABEL,
  BACKUPS_UNKNOWN_LAST_SUCCESS,
  BACKUPS_WHAT_TO_CHECK_LABEL,
  BACKUP_FAILURE_REASONS,
  BACKUP_STATE_BODIES,
  BACKUP_STATE_LABELS,
  BACKUP_STATE_TITLES,
  BACKUP_WHAT_TO_CHECK,
} from '../lib/copy';
import { managementErrorMessage } from '../lib/errors';
import { canViewBackups } from '../lib/permissions';
import { NoPermission } from '../ui/no-permission';

const DEFAULT_CLIENT = createBackupClient();

type StatusState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly answer: BackupStatusResponse };

export interface RespaldosPageProps {
  /** Injectable transport of `GET /api/v1/backups/status` (S51). */
  readonly client?: BackupClient;
}

/**
 * Backups screen of S52: whether the data has a recent, restorable copy.
 *
 * It shows the state the API answered in plain Spanish, the newest valid backup
 * in the browser's time zone with its size and, when something needs attention,
 * what to check. It has no restore action on purpose: restoring is a deliberate
 * offline procedure (S49) described in the project README.
 *
 * Only the `viewBackups` capability reaches it (S51): the hub does not offer the
 * entry to the other roles and a hand-typed URL shows the no-permission screen,
 * while the API is what actually refuses them.
 */
export function RespaldosPage({ client = DEFAULT_CLIENT }: RespaldosPageProps): JSX.Element {
  const { session, expireSession } = useSession();
  const actor = session?.user ?? null;
  const canView = actor !== null && canViewBackups(actor.role);

  const [answer, setAnswer] = useState<StatusState>({ status: 'loading' });
  /** Bumped by the retry button; the effect owns the request lifecycle. */
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!canView) {
      return;
    }
    let active = true;
    void client.getBackupStatus().then((result) => {
      if (!active) {
        return;
      }
      if (!result.ok) {
        if (result.failure.kind === 'http' && result.failure.status === 401) {
          expireSession();
          return;
        }
        setAnswer({ status: 'error', message: managementErrorMessage(result.failure) });
        return;
      }
      setAnswer({ status: 'ready', answer: result.data });
    });
    return () => {
      active = false;
    };
  }, [canView, client, expireSession, reloadToken]);

  const retry = (): void => {
    setAnswer({ status: 'loading' });
    setReloadToken((current) => current + 1);
  };

  if (actor === null || !canView) {
    return <NoPermission />;
  }

  return (
    <section aria-labelledby="page-title" className="mx-auto max-w-2xl">
      <nav aria-label="Ajustes">
        <Link
          to="/ajustes"
          className="inline-flex min-h-touch items-center text-sm font-medium text-primary underline underline-offset-4"
        >
          ← Ajustes
        </Link>
      </nav>
      <header className="mt-2">
        <h1 id="page-title" className="text-2xl font-semibold tracking-tight">
          Respaldos
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Las copias de seguridad de los datos de la empresa: cuándo se guardó la última y si hay
          algo que revisar.
        </p>
      </header>

      {answer.status === 'loading' ? (
        <p className="mt-6 text-sm text-muted-foreground">{BACKUPS_LOADING_MESSAGE}</p>
      ) : null}

      {answer.status === 'error' ? (
        <div
          role="alert"
          className="mt-6 rounded-control border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          <p>{answer.message}</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={retry}>
            Reintentar
          </Button>
        </div>
      ) : null}

      {answer.status === 'ready' ? <BackupStatusCard answer={answer.answer} /> : null}
    </section>
  );
}

/** The state, the newest valid backup and what to check, in one card. */
function BackupStatusCard({ answer }: { readonly answer: BackupStatusResponse }): JSX.Element {
  const { state } = answer;
  const check = state === 'ok' ? null : BACKUP_WHAT_TO_CHECK[state];
  const failureReason =
    answer.failureCode === null ? null : BACKUP_FAILURE_REASONS[answer.failureCode];

  return (
    <article
      aria-labelledby="backup-state-title"
      className="mt-6 rounded-panel border border-border bg-card p-4 sm:p-6"
    >
      <p className="inline-flex rounded-control bg-muted px-3 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {BACKUP_STATE_LABELS[state]}
      </p>
      <h2 id="backup-state-title" className="mt-3 text-lg font-semibold">
        {BACKUP_STATE_TITLES[state]}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{BACKUP_STATE_BODIES[state]}</p>

      {failureReason === null ? null : (
        <p className="mt-3 rounded-control border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
          {failureReason}
        </p>
      )}

      <dl className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">{BACKUPS_LAST_SUCCESS_LABEL}</dt>
          <dd className="text-sm">
            {answer.lastSuccessAt === null ? (
              state === 'unknown' ? (
                BACKUPS_UNKNOWN_LAST_SUCCESS
              ) : (
                BACKUPS_NEVER_LAST_SUCCESS
              )
            ) : (
              <time dateTime={answer.lastSuccessAt}>
                {formatBackupInstant(answer.lastSuccessAt)}
              </time>
            )}
          </dd>
        </div>
        {answer.sizeBytes === null ? null : (
          <div>
            <dt className="text-xs text-muted-foreground">{BACKUPS_SIZE_LABEL}</dt>
            <dd className="text-sm">{formatBackupSize(answer.sizeBytes)}</dd>
          </div>
        )}
        {answer.lastAttemptAt === null ? null : (
          <div>
            <dt className="text-xs text-muted-foreground">{BACKUPS_LAST_ATTEMPT_LABEL}</dt>
            <dd className="text-sm">
              <time dateTime={answer.lastAttemptAt}>
                {formatBackupInstant(answer.lastAttemptAt)}
              </time>
            </dd>
          </div>
        )}
      </dl>

      {check === null ? null : (
        <section aria-labelledby="backup-check-title" className="mt-4">
          <h3 id="backup-check-title" className="text-sm font-semibold">
            {BACKUPS_WHAT_TO_CHECK_LABEL}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">{check}</p>
        </section>
      )}

      <section className="mt-4 rounded-control border border-dashed border-border p-3">
        <h3 className="text-sm font-semibold">{BACKUPS_RESTORE_TITLE}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{BACKUPS_RESTORE_NOTE}</p>
      </section>
    </article>
  );
}
