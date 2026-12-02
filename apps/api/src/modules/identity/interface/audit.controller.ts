import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import type { AuditListResponse } from '@mipyme-os/contracts';
import type { AuditService } from '../application/audit.service';
import { AUDIT_SERVICE } from '../application/audit.service';
import { parseAuditListQuery } from './audit-query';
import { throwAuditError, unauthenticated } from './identity-http-errors';
import { RequirePermission } from './permission-route';
import type { IdentityRequest } from './session.guard';

/**
 * The audit trail of the session's business (S40, S41): one read, newest first.
 *
 * `viewAudit` is the owner's capability and nobody else's, and the guard answers
 * 403 for every other role and 401 without a session before this handler runs.
 * The trail names the addresses of every user, which is why the assumption is
 * that only the owner reads it (S41).
 *
 * There is no endpoint that changes or deletes a record and reading is not
 * recorded, so this controller only has `GET`.
 */
@Controller('audit')
export class AuditController {
  constructor(@Inject(AUDIT_SERVICE) private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('viewAudit')
  async list(
    @Query() query: unknown,
    @Req() request: IdentityRequest,
  ): Promise<AuditListResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    const input = parseAuditListQuery(query);
    try {
      return await this.audit.list(identity, input);
    } catch (error) {
      throwAuditError(error);
    }
  }
}
