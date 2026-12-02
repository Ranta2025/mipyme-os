import {
  AUDIT_EVENTS_HIDDEN_BY_DEFAULT,
  IDENTITY_AUDIT_EVENTS,
  type AuditEvent,
  type AuditListResponse,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuditQueryRepository } from './ports/audit-query.repository';
import type { UserManagementRepository } from './ports/user-management.repository';
import type { AuthenticatedSession } from './session.service';
import { encodeAuditCursor, type AuditCursor } from '../domain/audit-cursor';
import { ForbiddenError, UnauthenticatedError } from '../domain/identity-errors';
import { hasPermission } from '../domain/permissions';

/**
 * The audit trail of the session's business (S40, S41).
 *
 * It is a read: nothing is appended, and reading the trail is not recorded, so a
 * business cannot grow its own trail by looking at it.
 *
 * The actor is read again from the database inside the unit — role and active
 * state, never from the session — so `viewAudit` is decided on what the row says
 * now (S12). Only the owner carries it, because the trail names the addresses of
 * every user (S41).
 *
 * The list is newest first over the keyset index and hides `attempt_throttled`
 * unless the request asks for it: a burst writes thousands of them, and the page
 * is read newest first, so they would hide everything else (S41).
 */
export const AUDIT_SERVICE = Symbol('AuditService');

export interface AuditServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly users: UserManagementRepository;
  readonly audit: AuditQueryRepository;
}

export interface AuditListInput {
  readonly from?: Date;
  readonly to?: Date;
  readonly events?: readonly AuditEvent[];
  readonly userId?: string;
  readonly cursor?: AuditCursor;
  readonly limit: number;
}

export class AuditService {
  constructor(private readonly deps: AuditServiceDependencies) {}

  async list(identity: AuthenticatedSession, input: AuditListInput): Promise<AuditListResponse> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await this.deps.users.findInBusiness(identity.userId, identity.businessId);
      if (
        actor === undefined ||
        !actor.isActive ||
        actor.id !== identity.userId ||
        actor.businessId !== identity.businessId
      ) {
        throw new UnauthenticatedError();
      }
      if (!hasPermission(actor.role, 'viewAudit')) {
        throw new ForbiddenError();
      }

      const page = await this.deps.audit.list({
        businessId: actor.businessId,
        from: input.from,
        to: input.to,
        // Without a request for a type, every event but the hidden ones (S41).
        // Asking for `attempt_throttled` explicitly is what shows it.
        events:
          input.events ??
          IDENTITY_AUDIT_EVENTS.filter(
            (event) => !AUDIT_EVENTS_HIDDEN_BY_DEFAULT.includes(event),
          ),
        userId: input.userId,
        cursor: input.cursor,
        limit: input.limit,
      });

      return {
        entries: page.entries,
        nextCursor: page.nextCursor === null ? null : encodeAuditCursor(page.nextCursor),
      };
    });
  }
}
