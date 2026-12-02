import type { BackupStatusResponse } from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { Clock } from '../domain/ports/clock.port';
import type { BackupStatusReader } from './ports/backup-status-reader.port';
import type { UserManagementRepository } from './ports/user-management.repository';
import type { AuthenticatedSession } from './session.service';
import { describeBackupStatus, parseBackupStatusFile } from '../domain/backup-status';
import { ForbiddenError, UnauthenticatedError } from '../domain/identity-errors';
import { hasPermission } from '../domain/permissions';

/**
 * The backup status the panel shows (S51), same shape as the audit read.
 *
 * The actor is read again from the database inside the unit — role and active
 * state, never from the session — so `viewBackups` is decided on what the row
 * says now (S12). The capability belongs to the owner and the admin: the status
 * holds nothing sensitive and the admin may need it to act on a failed backup.
 *
 * Nothing is written: no audit row, because the audit does not record backups and
 * reading a status is not an event (S51, assumption of block 4).
 *
 * The file is read **after** the permission check and outside the transaction.
 * Two reasons: a role without the capability never causes the file to be opened,
 * and a slow or large file cannot hold a database connection while a backup runs.
 * Everything the file can be — missing, unreadable, invalid — is a state of the
 * answer, never an exception.
 */
export const BACKUP_STATUS_SERVICE = Symbol('BackupStatusService');

export interface BackupStatusServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly users: UserManagementRepository;
  readonly reader: BackupStatusReader;
  readonly clock: Clock;
}

export class BackupStatusService {
  constructor(private readonly deps: BackupStatusServiceDependencies) {}

  async read(identity: AuthenticatedSession): Promise<BackupStatusResponse> {
    await this.requireReader(identity);

    const text = await this.deps.reader.readText();
    // One instant for the whole answer: the reader uses it to refuse a file dated
    // from the future and the state uses it to decide staleness, so a read that
    // straddles a boundary cannot answer two different things (S45, S51).
    const now = this.deps.clock.now();
    const file = text === undefined ? undefined : parseBackupStatusFile(text, now);
    return describeBackupStatus(file, now);
  }

  /** Re-checks the actor and the capability before anything is read (S12). */
  private async requireReader(identity: AuthenticatedSession): Promise<void> {
    await this.deps.unitOfWork.run(async () => {
      const actor = await this.deps.users.findInBusiness(identity.userId, identity.businessId);
      if (
        actor === undefined ||
        !actor.isActive ||
        actor.id !== identity.userId ||
        actor.businessId !== identity.businessId
      ) {
        throw new UnauthenticatedError();
      }
      if (!hasPermission(actor.role, 'viewBackups')) {
        throw new ForbiddenError();
      }
    });
  }
}
