import { Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { BACKUP_STATUS_DEFAULT_FILE_PATH } from '@mipyme-os/contracts';
import { APP_CONFIG, type AppConfig } from '../../platform/config/app.config';
import { PostgresUnitOfWork } from '../../platform/database/postgres-unit-of-work';
import { AuditRepository, AUDIT_REPOSITORY } from './application/ports/audit.repository';
import {
  AUDIT_QUERY_REPOSITORY,
  type AuditQueryRepository,
} from './application/ports/audit-query.repository';
import {
  BACKUP_STATUS_READER,
  type BackupStatusReader,
} from './application/ports/backup-status-reader.port';
import {
  BRANCH_REPOSITORY,
  type BranchRepository,
} from './application/ports/branch.repository';
import {
  BUSINESS_REPOSITORY,
  type BusinessRepository,
} from './application/ports/business.repository';
import {
  LOGIN_ADMISSION_REPOSITORY,
  type LoginAdmissionRepository,
} from './application/ports/login-admission.repository';
import {
  LOGIN_THROTTLE_REPOSITORY,
  type LoginThrottleRepository,
} from './application/ports/login-throttle.repository';
import { SESSION_REPOSITORY, type SessionRepository } from './application/ports/session.repository';
import {
  USER_MANAGEMENT_REPOSITORY,
  type UserManagementRepository,
} from './application/ports/user-management.repository';
import { USER_REPOSITORY, type UserRepository } from './application/ports/user.repository';
import { AUDIT_SERVICE, AuditService } from './application/audit.service';
import { BACKUP_STATUS_SERVICE, BackupStatusService } from './application/backup-status.service';
import { BRANCH_SERVICE, BranchService } from './application/branch.service';
import { LOGIN_SERVICE, LoginService } from './application/login.service';
import { LOGOUT_SERVICE, LogoutService } from './application/logout.service';
import { OWN_PASSWORD_SERVICE, OwnPasswordService } from './application/own-password.service';
import { SESSION_SERVICE, SessionService } from './application/session.service';
import { SETUP_SERVICE, SetupService } from './application/setup.service';
import {
  USER_MANAGEMENT_SERVICE,
  UserManagementService,
} from './application/user-management.service';
import type { Clock } from './domain/ports/clock.port';
import { CLOCK } from './domain/ports/clock.port';
import { PASSWORD_HASHER, type PasswordHasher } from './domain/ports/password-hasher.port';
import {
  SESSION_TOKEN_PROVIDER,
  type SessionTokenProvider,
} from './domain/ports/session-token.port';
import { BoundedPasswordHasher } from './infrastructure/bounded-password-hasher';
import { CryptoSessionTokenProvider } from './infrastructure/crypto-session-token';
import { InMemoryLoginAdmission } from './infrastructure/in-memory-login-admission';
import { FileBackupStatusReader } from './infrastructure/file-backup-status.reader';
import { NodeArgon2PasswordHasher } from './infrastructure/node-argon2-password-hasher';
import { PostgresAuditQueryRepository } from './infrastructure/postgres-audit-query.repository';
import { PostgresAuditRepository } from './infrastructure/postgres-audit.repository';
import { PostgresBranchRepository } from './infrastructure/postgres-branch.repository';
import { PostgresBusinessRepository } from './infrastructure/postgres-business.repository';
import { PostgresLoginThrottleRepository } from './infrastructure/postgres-login-throttle.repository';
import { PostgresSessionRepository } from './infrastructure/postgres-session.repository';
import { PostgresUserRepository } from './infrastructure/postgres-user.repository';
import { SystemClock } from './infrastructure/system-clock';
import { AuditController } from './interface/audit.controller';
import { BackupsController } from './interface/backups.controller';
import { BranchesController } from './interface/branches.controller';
import { CLIENT_ADDRESS_POLICY, clientAddressPolicyFrom } from './interface/client-address';
import { SessionController } from './interface/session.controller';
import { SessionGuard } from './interface/session.guard';
import { SessionReadNoStoreMiddleware } from './interface/session-read-no-store.middleware';
import { UsersController } from './interface/users.controller';
import {
  loginThrottlePolicyFrom,
  sessionCookieSettingsFrom,
  sessionExpiryPolicyFrom,
} from './interface/identity-policies';
import { SESSION_COOKIE_SETTINGS, type SessionCookieSettings } from './interface/session-cookie';
import { SetupController } from './interface/setup.controller';

/**
 * Identity module: first run, login, sessions and their audit trail (S2-S7).
 *
 * The wiring is the hexagonal shape of the project: ports are class tokens the
 * application declares, adapters live in `infrastructure/`, controllers and the
 * guard in `interface/`, and the use cases are plain classes built by factories
 * so no Nest decorator leaks into `application/`.
 *
 * The platform is a global module (configuration, `UnitOfWork`, the pool), so this
 * module injects `APP_CONFIG` and `PostgresUnitOfWork` without importing it and
 * without creating a second pool.
 *
 * The session guard is registered globally here: every route of the API requires a
 * session unless its handler carries `@Public()` (S5), and every private route
 * must also declare `@AnySignedIn()` or `@RequirePermission(...)` (S12).
 *
 * The session read carries `Cache-Control: no-store` on every answer, so the
 * middleware runs before the guard can answer 401 without a handler header (S25).
 */
@Module({
  controllers: [
    SetupController,
    SessionController,
    UsersController,
    BranchesController,
    AuditController,
    BackupsController,
  ],
  providers: [
    {
      provide: SESSION_COOKIE_SETTINGS,
      useFactory: (config: AppConfig): SessionCookieSettings => sessionCookieSettingsFrom(config),
      inject: [APP_CONFIG],
    },
    {
      // Bounded concurrency (S23): a burst queues in memory instead of reaching
      // argon2 unmetered, and never holds a connection while it waits.
      provide: PASSWORD_HASHER,
      useFactory: (): PasswordHasher => new BoundedPasswordHasher(new NodeArgon2PasswordHasher()),
    },
    {
      provide: LOGIN_ADMISSION_REPOSITORY,
      useFactory: (): LoginAdmissionRepository => new InMemoryLoginAdmission(),
    },
    {
      provide: SESSION_TOKEN_PROVIDER,
      useFactory: (): SessionTokenProvider => new CryptoSessionTokenProvider(),
    },
    { provide: CLOCK, useFactory: (): Clock => new SystemClock() },
    {
      provide: BUSINESS_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): BusinessRepository =>
        new PostgresBusinessRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: USER_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): UserRepository =>
        new PostgresUserRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: SESSION_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): SessionRepository =>
        new PostgresSessionRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: USER_MANAGEMENT_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): UserManagementRepository =>
        new PostgresUserRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: AUDIT_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): AuditRepository =>
        new PostgresAuditRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: AUDIT_QUERY_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): AuditQueryRepository =>
        new PostgresAuditQueryRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: BRANCH_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): BranchRepository =>
        new PostgresBranchRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: LOGIN_THROTTLE_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): LoginThrottleRepository =>
        new PostgresLoginThrottleRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: CLIENT_ADDRESS_POLICY,
      useFactory: (config: AppConfig) => clientAddressPolicyFrom(config.trustedProxyCidrs),
      inject: [APP_CONFIG],
    },
    {
      provide: SETUP_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        businesses: BusinessRepository,
        branches: BranchRepository,
        users: UserRepository,
        sessions: SessionRepository,
        audit: AuditRepository,
        passwordHasher: PasswordHasher,
        tokens: SessionTokenProvider,
        clock: Clock,
        config: AppConfig,
      ): SetupService =>
        new SetupService({
          unitOfWork,
          businesses,
          branches,
          users,
          sessions,
          audit,
          passwordHasher,
          tokens,
          clock,
          sessionPolicy: sessionExpiryPolicyFrom(config),
        }),
      inject: [
        PostgresUnitOfWork,
        BUSINESS_REPOSITORY,
        BRANCH_REPOSITORY,
        USER_REPOSITORY,
        SESSION_REPOSITORY,
        AUDIT_REPOSITORY,
        PASSWORD_HASHER,
        SESSION_TOKEN_PROVIDER,
        CLOCK,
        APP_CONFIG,
      ],
    },
    {
      provide: LOGIN_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        businesses: BusinessRepository,
        users: UserRepository,
        sessions: SessionRepository,
        audit: AuditRepository,
        throttleAttempts: LoginThrottleRepository,
        admissions: LoginAdmissionRepository,
        passwordHasher: PasswordHasher,
        tokens: SessionTokenProvider,
        clock: Clock,
        config: AppConfig,
      ): LoginService =>
        new LoginService({
          unitOfWork,
          businesses,
          users,
          sessions,
          audit,
          throttleAttempts,
          admissions,
          passwordHasher,
          tokens,
          clock,
          sessionPolicy: sessionExpiryPolicyFrom(config),
          throttle: loginThrottlePolicyFrom(config),
        }),
      inject: [
        PostgresUnitOfWork,
        BUSINESS_REPOSITORY,
        USER_REPOSITORY,
        SESSION_REPOSITORY,
        AUDIT_REPOSITORY,
        LOGIN_THROTTLE_REPOSITORY,
        LOGIN_ADMISSION_REPOSITORY,
        PASSWORD_HASHER,
        SESSION_TOKEN_PROVIDER,
        CLOCK,
        APP_CONFIG,
      ],
    },
    {
      provide: SESSION_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        users: UserRepository,
        businesses: BusinessRepository,
        sessions: SessionRepository,
        tokens: SessionTokenProvider,
        clock: Clock,
        config: AppConfig,
      ): SessionService =>
        new SessionService({
          unitOfWork,
          users,
          businesses,
          sessions,
          tokens,
          clock,
          sessionPolicy: sessionExpiryPolicyFrom(config),
        }),
      inject: [
        PostgresUnitOfWork,
        USER_REPOSITORY,
        BUSINESS_REPOSITORY,
        SESSION_REPOSITORY,
        SESSION_TOKEN_PROVIDER,
        CLOCK,
        APP_CONFIG,
      ],
    },
    {
      provide: LOGOUT_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        users: UserManagementRepository,
        sessions: SessionRepository,
        audit: AuditRepository,
        clock: Clock,
      ): LogoutService => new LogoutService({ unitOfWork, users, sessions, audit, clock }),
      inject: [
        PostgresUnitOfWork,
        USER_MANAGEMENT_REPOSITORY,
        SESSION_REPOSITORY,
        AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: USER_MANAGEMENT_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        users: UserManagementRepository,
        sessions: SessionRepository,
        audit: AuditRepository,
        passwordHasher: PasswordHasher,
        clock: Clock,
        config: AppConfig,
      ): UserManagementService =>
        new UserManagementService({
          unitOfWork,
          users,
          sessions,
          audit,
          passwordHasher,
          clock,
          sessionPolicy: sessionExpiryPolicyFrom(config),
        }),
      inject: [
        PostgresUnitOfWork,
        USER_MANAGEMENT_REPOSITORY,
        SESSION_REPOSITORY,
        AUDIT_REPOSITORY,
        PASSWORD_HASHER,
        CLOCK,
        APP_CONFIG,
      ],
    },
    {
      provide: OWN_PASSWORD_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        users: UserManagementRepository,
        sessions: SessionRepository,
        audit: AuditRepository,
        throttleAttempts: LoginThrottleRepository,
        admissions: LoginAdmissionRepository,
        passwordHasher: PasswordHasher,
        clock: Clock,
        config: AppConfig,
      ): OwnPasswordService =>
        new OwnPasswordService({
          unitOfWork,
          users,
          sessions,
          audit,
          throttleAttempts,
          admissions,
          passwordHasher,
          clock,
          sessionPolicy: sessionExpiryPolicyFrom(config),
          throttle: loginThrottlePolicyFrom(config),
        }),
      inject: [
        PostgresUnitOfWork,
        USER_MANAGEMENT_REPOSITORY,
        SESSION_REPOSITORY,
        AUDIT_REPOSITORY,
        LOGIN_THROTTLE_REPOSITORY,
        LOGIN_ADMISSION_REPOSITORY,
        PASSWORD_HASHER,
        CLOCK,
        APP_CONFIG,
      ],
    },
    {
      provide: BRANCH_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        branches: BranchRepository,
        users: UserManagementRepository,
        audit: AuditRepository,
        clock: Clock,
      ): BranchService =>
        new BranchService({ unitOfWork, branches, users, audit, clock }),
      inject: [
        PostgresUnitOfWork,
        BRANCH_REPOSITORY,
        USER_MANAGEMENT_REPOSITORY,
        AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: BACKUP_STATUS_READER,
      // S51: one file of the read-only `backup-status` volume; never the dumps.
      useFactory: (config: AppConfig): BackupStatusReader =>
        new FileBackupStatusReader(config.backupStatusPath ?? BACKUP_STATUS_DEFAULT_FILE_PATH),
      inject: [APP_CONFIG],
    },
    {
      provide: AUDIT_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        users: UserManagementRepository,
        audit: AuditQueryRepository,
      ): AuditService => new AuditService({ unitOfWork, users, audit }),
      inject: [PostgresUnitOfWork, USER_MANAGEMENT_REPOSITORY, AUDIT_QUERY_REPOSITORY],
    },
    {
      provide: BACKUP_STATUS_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        users: UserManagementRepository,
        reader: BackupStatusReader,
        clock: Clock,
      ): BackupStatusService => new BackupStatusService({ unitOfWork, users, reader, clock }),
      inject: [PostgresUnitOfWork, USER_MANAGEMENT_REPOSITORY, BACKUP_STATUS_READER, CLOCK],
    },
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
})
export class IdentityModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // The path is relative to the global prefix, so this covers the versioned
    // routes the panel calls (S25, S51).
    consumer
      .apply(SessionReadNoStoreMiddleware)
      .forRoutes('auth/session', 'audit', 'backups/status');
  }
}
