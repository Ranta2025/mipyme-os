import { Controller, Get, Inject, Req } from '@nestjs/common';
import type { BackupStatusResponse } from '@mipyme-os/contracts';
import type { BackupStatusService } from '../application/backup-status.service';
import { BACKUP_STATUS_SERVICE } from '../application/backup-status.service';
import { throwBackupStatusError, unauthenticated } from './identity-http-errors';
import { RequirePermission } from './permission-route';
import type { IdentityRequest } from './session.guard';

/**
 * The backup status of the install (S51): one read, nothing else.
 *
 * `viewBackups` closes it (owner and admin, S12): the guard answers 401 without a
 * session and 403 for the other roles before this handler runs. The read is not
 * recorded and there is no endpoint that takes, verifies or restores a backup
 * from the panel — restoring is a deliberate offline procedure.
 *
 * The answer is always HTTP 200, also for a missing or invalid status file
 * (`state: 'unknown'`), because that is a fact the panel must report in plain
 * Spanish instead of an error page. `Cache-Control: no-store` comes from the
 * middleware of the module, so the 401 and the 403 carry it too.
 */
@Controller('backups')
export class BackupsController {
  constructor(@Inject(BACKUP_STATUS_SERVICE) private readonly status: BackupStatusService) {}

  @Get('status')
  @RequirePermission('viewBackups')
  async read(@Req() request: IdentityRequest): Promise<BackupStatusResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    try {
      return await this.status.read(identity);
    } catch (error) {
      throwBackupStatusError(error);
    }
  }
}
