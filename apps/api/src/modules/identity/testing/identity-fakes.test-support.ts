import { createHash, randomUUID } from 'node:crypto';
import type { UserRole } from '@mipyme-os/contracts';
import type { Branch } from '../domain/branch';
import type { Business } from '../domain/business';
import type { User } from '../domain/user';

/**
 * In-memory adapters for the use case tests: no Nest container, no PostgreSQL, no
 * Docker. The fake unit of work snapshots the store, so a test can assert that a
 * rejected unit leaves no row behind, exactly like the PostgreSQL adapter does.
 *
 * The real adapters (drizzle + PostgreSQL) are proven separately by the
 * integration suite; these fakes only prove the use case rules.
 */

import { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuditEntry } from '../domain/audit';
import type { Clock } from '../domain/ports/clock.port';
import type { PasswordHasher, PasswordHasherOptions } from '../domain/ports/password-hasher.port';
import type { SessionToken, SessionTokenProvider } from '../domain/ports/session-token.port';
import type { Session } from '../domain/session';
import type { AuditRepository } from '../application/ports/audit.repository';
import type {
  BranchActiveChange,
  BranchEdit,
  BranchRepository,
  NewBranch,
} from '../application/ports/branch.repository';
import type { BusinessRepository, NewBusiness } from '../application/ports/business.repository';
import type {
  LoginAdmission,
  LoginAdmissionRepository,
} from '../application/ports/login-admission.repository';
import type {
  LoginAttemptKey,
  LoginFailureWindow,
  LoginFailureWindowState,
  LoginThrottleRepository,
} from '../application/ports/login-throttle.repository';
import type {
  NewSession,
  RevokeUserSessionsInput,
  SessionRepository,
} from '../application/ports/session.repository';

import type { NewUser, UserRepository } from '../application/ports/user.repository';
import type {
  UserActiveChange,
  UserListQuery,
  UserManagementRepository,
  UserNameAndRoleChange,
  UserPasswordHashChange,
} from '../application/ports/user-management.repository';
import {
  BranchNameAlreadyTakenError,
  MainBranchUndeactivatableError,
  UsernameAlreadyTakenError,
} from '../domain/identity-errors';
import {
  loginThrottleBucketName,
  loginThrottleLockNames,
  loginThrottlePairName,
  type LoginThrottleBucket,
} from '../domain/login-throttle';
import { normalizeUsername } from '../domain/username';

export interface IdentitySnapshot {
  readonly businesses: readonly Business[];
  readonly branches: readonly Branch[];
  readonly users: readonly User[];
  readonly sessions: readonly Session[];
  readonly audit: readonly AuditEntry[];
}

/** Shared state of the fake repositories, with commit/rollback semantics. */
export class FakeIdentityStore {
  businesses: Business[] = [];
  branches: Branch[] = [];
  users: User[] = [];
  sessions: Session[] = [];
  audit: AuditEntry[] = [];

  snapshot(): IdentitySnapshot {
    return {
      businesses: [...this.businesses],
      branches: [...this.branches],
      users: [...this.users],
      sessions: [...this.sessions],
      audit: [...this.audit],
    };
  }

  restore(snapshot: IdentitySnapshot): void {
    this.businesses = [...snapshot.businesses];
    this.branches = [...snapshot.branches];
    this.users = [...snapshot.users];
    this.sessions = [...snapshot.sessions];
    this.audit = [...snapshot.audit];
  }
}

/** The kernel port with commit (resolve) and rollback (reject) semantics. */
export class FakeUnitOfWork extends UnitOfWork {
  runs = 0;
  commits = 0;
  rollbacks = 0;
  /**
   * Units open right now. A test asserts it is 0 while a password is hashed or
   * verified (S23): the real adapter holds a transaction and a pooled connection
   * for as long as its `run()` is pending, so counting them here is what proves
   * the expensive work happens outside.
   */
  open = 0;

  constructor(private readonly store: FakeIdentityStore) {
    super();
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.runs += 1;
    this.open += 1;
    const snapshot = this.store.snapshot();
    try {
      const value = await work();
      this.commits += 1;
      return value;
    } catch (error) {
      this.rollbacks += 1;
      this.store.restore(snapshot);
      throw error;
    } finally {
      this.open -= 1;
    }
  }
}

export class FakeClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return new Date(this.current);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }

  set(at: Date): void {
    this.current = new Date(at);
  }
}

/** Deterministic stand-in for argon2: fast and inspectable. */
export class FakePasswordHasher implements PasswordHasher {
  readonly hashed: string[] = [];
  readonly verified: string[] = [];
  private failure: Error | undefined;

  failWith(error: Error): void {
    this.failure = error;
  }

  hash(password: string, _options?: PasswordHasherOptions): Promise<string> {
    if (this.failure !== undefined) {
      return Promise.reject(this.failure);
    }
    this.hashed.push(password);
    return Promise.resolve(`argon2id$${password}`);
  }

  verify(passwordHash: string, password: string): Promise<boolean> {
    this.verified.push(passwordHash);
    return Promise.resolve(passwordHash === `argon2id$${password}`);
  }
}

export class FakeSessionTokenProvider implements SessionTokenProvider {
  private sequence = 0;

  create(): SessionToken {
    this.sequence += 1;
    const value = `token-${this.sequence}`;
    return { value, hash: this.hash(value) };
  }

  hash(value: string): string {
    // Same shape as the real adapter: the hash does not contain the token.
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }
}

export class FakeBusinessRepository implements BusinessRepository {
  /** Forces the next create to fail like the unique constraint of the install. */
  failNextCreate: Error | undefined;

  constructor(private readonly store: FakeIdentityStore) {}

  count(): Promise<number> {
    return Promise.resolve(this.store.businesses.length);
  }

  findById(id: string): Promise<Business | undefined> {
    return Promise.resolve(this.store.businesses.find((business) => business.id === id));
  }

  create(input: NewBusiness): Promise<Business> {
    if (this.failNextCreate !== undefined) {
      const failure = this.failNextCreate;
      this.failNextCreate = undefined;
      return Promise.reject(failure);
    }
    const business: Business = { id: randomUUID(), name: input.name };
    this.store.businesses.push(business);
    return Promise.resolve(business);
  }
}

/**
 * The two owner rules the database enforces with an index and a check (S11).
 *
 * A fake that accepted a second owner, or an inactive one, would let a use case
 * test pass on a state the real server refuses — the whole reason S33 asks for
 * them here. The error carries the constraint name, like the driver does.
 */
function assertOwnerConstraints(users: readonly User[]): void {
  const owners = new Map<string, number>();
  for (const user of users) {
    if (user.role !== 'owner') {
      continue;
    }
    if (!user.isActive) {
      throw new Error('identity_user_owner_active_check: el propietario debe estar activo');
    }
    const total = (owners.get(user.businessId) ?? 0) + 1;
    if (total > 1) {
      throw new Error('identity_user_single_owner_unique: un solo propietario por empresa');
    }
    owners.set(user.businessId, total);
  }
}

export class FakeUserRepository implements UserRepository, UserManagementRepository {
  constructor(
    private readonly store: FakeIdentityStore,
    private readonly calls: string[] = [],
  ) {}

  create(input: NewUser): Promise<User> {
    const normalized = normalizeUsername(input.username);
    if (this.store.users.some((user) => normalizeUsername(user.username) === normalized)) {
      return Promise.reject(new UsernameAlreadyTakenError());
    }
    const user: User = {
      id: randomUUID(),
      businessId: input.businessId,
      fullName: input.fullName,
      username: input.username,
      passwordHash: input.passwordHash,
      role: input.role,
      isActive: input.isActive,
    };
    try {
      assertOwnerConstraints([...this.store.users, user]);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.store.users = [...this.store.users, user];
    return Promise.resolve(user);
  }

  findByUsername(username: string): Promise<User | undefined> {
    const normalized = normalizeUsername(username);
    return Promise.resolve(
      this.store.users.find((user) => normalizeUsername(user.username) === normalized),
    );
  }

  findById(id: string): Promise<User | undefined> {
    return Promise.resolve(this.store.users.find((user) => user.id === id));
  }

  lockById(id: string): Promise<User | undefined> {
    const user = this.store.users.find((candidate) => candidate.id === id);
    return Promise.resolve(user);
  }

  createUser(input: NewUser): Promise<User> {
    return this.create(input);
  }

  list(query: UserListQuery): Promise<readonly User[]> {
    return Promise.resolve(
      this.store.users
        .filter((user) => user.businessId === query.businessId)
        .sort((left, right) => left.fullName.localeCompare(right.fullName)),
    );
  }

  findInBusiness(id: string, businessId: string): Promise<User | undefined> {
    return Promise.resolve(
      this.store.users.find((user) => user.id === id && user.businessId === businessId),
    );
  }

  lockByIds(ids: readonly string[]): Promise<readonly User[]> {
    const wanted = new Set(ids);
    this.calls.push(`user:lock:${[...wanted].sort().join(',')}`);
    return Promise.resolve(
      this.store.users
        .filter((user) => wanted.has(user.id))
        .sort((left, right) => left.id.localeCompare(right.id)),
    );
  }

  updateNameAndRole(input: UserNameAndRoleChange): Promise<User | undefined> {
    let updated: User | undefined;
    const next = this.store.users.map((user) => {
      if (user.id !== input.id || user.businessId !== input.businessId) {
        return user;
      }
      updated = { ...user, fullName: input.fullName, role: input.role };
      return updated;
    });
    try {
      assertOwnerConstraints(next);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.store.users = next;
    return Promise.resolve(updated);
  }

  setActive(input: UserActiveChange): Promise<User | undefined> {
    let updated: User | undefined;
    const next = this.store.users.map((user) => {
      if (user.id !== input.id || user.businessId !== input.businessId) {
        return user;
      }
      updated = { ...user, isActive: input.isActive };
      return updated;
    });
    try {
      assertOwnerConstraints(next);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.store.users = next;
    return Promise.resolve(updated);
  }

  setPasswordHash(input: UserPasswordHashChange): Promise<void> {
    this.store.users = this.store.users.map((user) =>
      user.id === input.id && user.businessId === input.businessId
        ? { ...user, passwordHash: input.passwordHash }
        : user,
    );
    return Promise.resolve();
  }
}

/**
 * The branch rules the database enforces with two indexes and a check (S35): a
 * name unique per business ignoring case, one main branch, and a main branch
 * that stays active. A fake without them would let a use case test pass on a
 * state the real server refuses.
 *
 * The lock order of decision 0007 is observable through `calls`: the use cases
 * share one log with `FakeUserRepository`, so a test pins "branch row first, then
 * the actor row".
 */
function assertBranchConstraints(branches: readonly Branch[]): void {
  const names = new Set<string>();
  const mainByBusiness = new Map<string, number>();
  for (const branch of branches) {
    const name = `${branch.businessId}:${branch.name.trim().toLowerCase()}`;
    if (names.has(name)) {
      throw new BranchNameAlreadyTakenError();
    }
    names.add(name);
    if (branch.isMain && !branch.isActive) {
      throw new MainBranchUndeactivatableError();
    }
    if (branch.isMain) {
      const total = (mainByBusiness.get(branch.businessId) ?? 0) + 1;
      if (total > 1) {
        throw new Error('branch_single_main_unique: una sola sucursal principal por empresa');
      }
      mainByBusiness.set(branch.businessId, total);
    }
  }
}

export class FakeBranchRepository implements BranchRepository {
  constructor(
    private readonly store: FakeIdentityStore,
    private readonly calls: string[] = [],
  ) {}

  list(businessId: string): Promise<readonly Branch[]> {
    return Promise.resolve(
      this.store.branches
        .filter((branch) => branch.businessId === businessId)
        .sort((left, right) => {
          if (left.isMain !== right.isMain) {
            return left.isMain ? -1 : 1;
          }
          return left.name.localeCompare(right.name);
        }),
    );
  }

  create(input: NewBranch): Promise<Branch> {
    const branch: Branch = {
      id: randomUUID(),
      businessId: input.businessId,
      name: input.name,
      address: input.address,
      phone: input.phone,
      isActive: true,
      isMain: input.isMain,
    };
    try {
      assertBranchConstraints([...this.store.branches, branch]);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.store.branches = [...this.store.branches, branch];
    return Promise.resolve(branch);
  }

  findInBusiness(id: string, businessId: string): Promise<Branch | undefined> {
    return Promise.resolve(
      this.store.branches.find(
        (branch) => branch.id === id && branch.businessId === businessId,
      ),
    );
  }

  lockInBusiness(id: string, businessId: string): Promise<Branch | undefined> {
    this.calls.push(`branch:lock:${id}`);
    return this.findInBusiness(id, businessId);
  }

  update(input: BranchEdit): Promise<Branch | undefined> {
    let updated: Branch | undefined;
    const next = this.store.branches.map((branch) => {
      if (branch.id !== input.id || branch.businessId !== input.businessId) {
        return branch;
      }
      updated = { ...branch, name: input.name, address: input.address, phone: input.phone };
      return updated;
    });
    try {
      assertBranchConstraints(next);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.store.branches = next;
    return Promise.resolve(updated);
  }

  setActive(input: BranchActiveChange): Promise<Branch | undefined> {
    let updated: Branch | undefined;
    const next = this.store.branches.map((branch) => {
      if (branch.id !== input.id || branch.businessId !== input.businessId) {
        return branch;
      }
      updated = { ...branch, isActive: input.isActive };
      return updated;
    });
    try {
      assertBranchConstraints(next);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.store.branches = next;
    return Promise.resolve(updated);
  }
}

export class FakeSessionRepository implements SessionRepository {
  constructor(private readonly store: FakeIdentityStore) {}

  create(input: NewSession): Promise<Session> {
    const session: Session = {
      id: randomUUID(),
      businessId: input.businessId,
      userId: input.userId,
      tokenHash: input.tokenHash,
      createdAt: input.createdAt,
      lastUsedAt: input.lastUsedAt,
      revokedAt: null,
    };
    this.store.sessions.push(session);
    return Promise.resolve(session);
  }

  findByTokenHash(tokenHash: string): Promise<Session | undefined> {
    return Promise.resolve(this.store.sessions.find((session) => session.tokenHash === tokenHash));
  }

  findById(id: string): Promise<Session | undefined> {
    return Promise.resolve(this.store.sessions.find((session) => session.id === id));
  }

  touchLastUsed(sessionId: string, at: Date): Promise<void> {
    this.store.sessions = this.store.sessions.map((session) =>
      session.id === sessionId ? { ...session, lastUsedAt: at } : session,
    );
    return Promise.resolve();
  }

  revoke(sessionId: string, at: Date): Promise<void> {
    this.store.sessions = this.store.sessions.map((session) =>
      session.id === sessionId ? { ...session, revokedAt: at } : session,
    );
    return Promise.resolve();
  }

  revokeAllForUser(input: RevokeUserSessionsInput): Promise<void> {
    this.store.sessions = this.store.sessions.map((session) =>
      session.userId === input.userId &&
      session.revokedAt === null &&
      session.id !== input.exceptSessionId
        ? { ...session, revokedAt: input.at }
        : session,
    );
    return Promise.resolve();
  }
}

export class FakeAuditRepository implements AuditRepository {
  /** Forces the next append to fail, to prove the unit rolls back. */
  failNextAppend: Error | undefined;

  constructor(private readonly store: FakeIdentityStore) {}

  append(entry: AuditEntry): Promise<void> {
    if (this.failNextAppend !== undefined) {
      const failure = this.failNextAppend;
      this.failNextAppend = undefined;
      return Promise.reject(failure);
    }
    this.store.audit.push(entry);
    return Promise.resolve();
  }
}

/**
 * The throttle over the same fake rows the audit adapter reads. The real
 * serialisation (advisory locks in PostgreSQL) is proven by the integration
 * suite; here the fake only shows that the locks are taken before the count, and
 * that a throttle held by somebody else refuses the attempt instead of waiting
 * (S23).
 */
export class FakeLoginThrottleRepository implements LoginThrottleRepository {
  /** Every claim, blocking or not: the order tests read this list. */
  readonly locks: LoginAttemptKey[] = [];
  /** The claims of the reservation, which are the ones a test contends. */
  readonly claims: LoginAttemptKey[] = [];
  /** Set by a test: the throttle of every bucket is taken by another attempt. */
  contended = false;

  constructor(private readonly store: FakeIdentityStore) {}

  lock(key: LoginAttemptKey): Promise<void> {
    // The outcome row waits for the throttle: in the fake there is never anybody
    // else inside it, so the wait is immediate.
    this.locks.push(key);
    return Promise.resolve();
  }

  tryLock(key: LoginAttemptKey): Promise<boolean> {
    this.locks.push(key);
    this.claims.push(key);
    return Promise.resolve(!this.contended);
  }

  countFailures(query: LoginFailureWindow): Promise<LoginFailureWindowState> {
    const counted = this.store.audit.filter(
      (entry) =>
        (entry.event === 'login_failed' || entry.event === 'password_change_failed') &&
        entry.occurredAt.getTime() >= query.since.getTime() &&
        (entry.username === query.username || entry.address === query.address),
    );
    const oldestOf = (entries: readonly AuditEntry[]): Date | null =>
      entries.length === 0
        ? null
        : new Date(Math.min(...entries.map((entry) => entry.occurredAt.getTime())));
    const ofUsername = counted.filter((entry) => entry.username === query.username);
    const ofAddress = counted.filter((entry) => entry.address === query.address);
    return Promise.resolve({
      failures: counted.length,
      oldestFailureAt: oldestOf(counted),
      // The union of the two buckets, and each bucket on its own: the use case
      // remembers only the window that really reached the limit (S3, S23).
      usernameFailures: ofUsername.length,
      oldestUsernameFailureAt: oldestOf(ofUsername),
      addressFailures: ofAddress.length,
      oldestAddressFailureAt: oldestOf(ofAddress),
    });
  }
}

/**
 * The admission slots of the process, over the same bucket names the real
 * adapter uses (S23). The real one is `InMemoryLoginAdmission`; this fake exposes
 * what the use cases did with it, and lets a test occupy a bucket on purpose.
 */
export class FakeLoginAdmission implements LoginAdmissionRepository {
  readonly reservations: {
    readonly username: string;
    readonly address: string;
    readonly slots: number;
  }[] = [];
  /** Windows this process was told are exhausted, in the order it was told (S23). */
  readonly exhaustedWindows: { readonly bucket: LoginThrottleBucket; readonly until: Date }[] = [];
  private readonly inFlightByBucket = new Map<string, number>();
  private readonly exhaustedUntilByBucket = new Map<string, number>();
  private readonly exhaustedUntilByPair = new Map<string, number>();

  markWindowExhausted(bucket: LoginThrottleBucket, until: Date): void {
    this.exhaustedWindows.push({ bucket, until });
    const instant = until.getTime();
    const windows =
      bucket.kind === 'pair' ? this.exhaustedUntilByPair : this.exhaustedUntilByBucket;
    const name =
      bucket.kind === 'pair' ? loginThrottlePairName(bucket) : loginThrottleBucketName(bucket);
    if ((windows.get(name) ?? 0) < instant) {
      windows.set(name, instant);
    }
  }

  isWindowExhausted(key: LoginAttemptKey, now: Date): boolean {
    const instant = now.getTime();
    return [
      ...loginThrottleLockNames(key).map(
        (name) => (this.exhaustedUntilByBucket.get(name) ?? 0) > instant,
      ),
      (this.exhaustedUntilByPair.get(loginThrottlePairName(key)) ?? 0) > instant,
    ].some(Boolean);
  }

  inFlight(key: LoginAttemptKey): number {
    return Math.max(
      0,
      ...loginThrottleLockNames(key).map((name) => this.inFlightByBucket.get(name) ?? 0),
    );
  }

  reserve(key: LoginAttemptKey, slots: number): LoginAdmission | undefined {
    this.reservations.push({ username: key.username, address: key.address, slots });
    if (slots <= 0) {
      return undefined;
    }
    const buckets = loginThrottleLockNames(key);
    if (buckets.some((name) => (this.inFlightByBucket.get(name) ?? 0) >= slots)) {
      return undefined;
    }
    for (const name of buckets) {
      this.inFlightByBucket.set(name, (this.inFlightByBucket.get(name) ?? 0) + 1);
    }
    let released = false;
    return {
      release: (): void => {
        if (released) {
          return;
        }
        released = true;
        for (const name of buckets) {
          const remaining = (this.inFlightByBucket.get(name) ?? 1) - 1;
          if (remaining <= 0) {
            this.inFlightByBucket.delete(name);
          } else {
            this.inFlightByBucket.set(name, remaining);
          }
        }
      },
    };
  }
}

/** Role of the only user the first block creates. */
export const OWNER_ROLE: UserRole = 'owner';
